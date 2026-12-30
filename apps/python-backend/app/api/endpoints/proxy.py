import hmac
from urllib.parse import urlparse

from fastapi import APIRouter, Request, Response

from app.core.access import PREVIEW_KEY
import httpx

router = APIRouter()

@router.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"])
async def proxy_request(path: str, request: Request):
    target_url = request.headers.get("x-proxy-target") or request.query_params.get("target")
    if not target_url:
        return Response(content="Missing x-proxy-target header or target query param", status_code=400)
    if urlparse(target_url).scheme not in ("http", "https"):
        return Response(content="Only http and https addresses are allowed", status_code=400)
    if "x-proxy-target" not in request.headers:
        # Preview links: the key proves that the IDE made the link
        if not hmac.compare_digest(request.query_params.get("key", "").encode(), PREVIEW_KEY.encode()):
            return Response(content="Not allowed", status_code=403)
    
    # Forward the request
    async with httpx.AsyncClient() as client:
        body = await request.body()
        headers = dict(request.headers)
        # Strip problematic hop-by-hop headers and encodings
        for h in ["host", "content-length", "x-proxy-target", "accept-encoding",
                  "x-aeres-token", "origin", "referer", "cookie"]:
            headers.pop(h, None)
        headers = {k: v for k, v in headers.items() if not k.startswith("x-ai-")}

        try:
            kwargs = {
                "method": request.method,
                "url": target_url,
                "headers": headers,
                "follow_redirects": True,
                "timeout": 30.0
            }
            if request.method not in ("GET", "HEAD", "OPTIONS"):
                kwargs["content"] = body
                
            res = await client.request(**kwargs)
            headers_to_return = dict(res.headers)
            headers_to_return.pop("content-encoding", None)
            headers_to_return.pop("content-length", None)
            headers_to_return.pop("transfer-encoding", None)
            headers_to_return.pop("x-frame-options", None)
            headers_to_return.pop("content-security-policy", None)
            
            # These belong to the other site and must not apply to the backend address
            for h in [h for h in headers_to_return if h.startswith("access-control-") or h == "set-cookie"]:
                headers_to_return.pop(h)

            content = res.content
            # Inject <base> tag to fix relative assets (CSS, JS, images)
            content_type = headers_to_return.get("content-type", "")
            if "text/html" in content_type:
                parsed = urlparse(target_url)
                # We use the exact target url or its root as the base
                base_url = f"{parsed.scheme}://{parsed.netloc}/"
                
                try:
                    html_str = content.decode("utf-8")
                    base_tag = f'<base href="{base_url}">'
                    
                    import re
                    if "<head" in html_str.lower():
                        html_str = re.sub(r'(<head[^>]*>)', r'\1\n' + base_tag, html_str, count=1, flags=re.IGNORECASE)
                    else:
                        html_str = base_tag + html_str
                        
                    content = html_str.encode("utf-8")
                except:
                    pass
            
            return Response(
                content=content,
                status_code=res.status_code,
                headers=headers_to_return
            )
        except Exception as e:
            return Response(content=str(e), status_code=500)
