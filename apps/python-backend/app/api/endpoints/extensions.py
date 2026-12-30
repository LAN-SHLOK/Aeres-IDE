from fastapi import APIRouter, HTTPException
import os
import json
import shutil

router = APIRouter()

from app.core.config import base_dir
from app.core.safe_paths import is_safe_name

def get_marketplace_data():
    marketplace_file = os.path.join(base_dir, "app", "data", "marketplace.json")
    try:
        with open(marketplace_file, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        print(f"Error loading marketplace.json: {e}")
        return []

def get_extensions_dir(workspace_root: str, create: bool = True) -> str:
    # We will use an "extensions" directory at the root of the workspace
    ext_dir = os.path.join(workspace_root, "extensions")
    if create and not os.path.exists(ext_dir):
        try:
            os.makedirs(ext_dir)
        except Exception:
            pass
    return ext_dir

@router.get("/marketplace")
async def get_marketplace():
    """Returns the list of available extensions in the marketplace."""
    return [{"id": ext["id"], "name": ext["name"], "desc": ext["desc"], "author": ext["author"], "popular": ext.get("popular", False)} for ext in get_marketplace_data()]

@router.post("/installed")
async def get_installed(body: dict):
    """Extensions installed in the project (extensions/<id>/manifest.json), with name and description."""
    workspace_root = body.get("rootPath")
    if not workspace_root:
        return []
    
    # Listing must not create an "extensions" folder in the user's project
    ext_dir = get_extensions_dir(workspace_root, create=False)
    installed = []
    
    if os.path.exists(ext_dir):
        for entry in sorted(os.listdir(ext_dir)):
            manifest_path = os.path.join(ext_dir, entry, "manifest.json")
            if not os.path.isfile(manifest_path):
                continue
            # Name and description come from the manifest, so extensions loaded from a folder can be shown too
            try:
                with open(manifest_path, "r", encoding="utf-8") as f:
                    manifest = json.load(f)
                if not isinstance(manifest, dict):
                    manifest = {}
            except Exception:
                manifest = {}
            text = lambda key, default="": str(manifest.get(key) or default)[:300]
            installed.append({"id": entry, "name": text("name", entry), "desc": text("desc", text("description")),
                              "author": text("author")})

    return installed

@router.post("/install")
async def install_extension(body: dict):
    """Writes a built-in extension into <project>/extensions/<id>/."""
    ext_id = body.get("id")
    workspace_root = body.get("rootPath")
    
    if not ext_id or not workspace_root:
        raise HTTPException(status_code=400, detail="Missing id or rootPath")
        
    marketplace = get_marketplace_data()
    ext_data = next((e for e in marketplace if e["id"] == ext_id), None)
    if not ext_data:
        raise HTTPException(status_code=404, detail="Extension not found in marketplace")
        
    ext_dir = get_extensions_dir(workspace_root)
    target_dir = os.path.join(ext_dir, ext_id)
    
    try:
        if not os.path.exists(target_dir):
            os.makedirs(target_dir)
            
        # Write manifest
        manifest = {
            "id": ext_data["id"],
            "name": ext_data["name"],
            "desc": ext_data["desc"],
            "author": ext_data["author"],
            "main": "main.js"
        }
        with open(os.path.join(target_dir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f)
            
        # Write main.js
        with open(os.path.join(target_dir, "main.js"), "w", encoding="utf-8") as f:
            f.write(ext_data.get("main_code", "module.exports = {};"))
            
        return {"success": True, "id": ext_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/uninstall")
async def uninstall_extension(body: dict):
    """Removes an extension from the local directory."""
    ext_id = body.get("id")
    workspace_root = body.get("rootPath")
    
    if not ext_id or not workspace_root:
        raise HTTPException(status_code=400, detail="Missing id or rootPath")
    if not is_safe_name(ext_id):
        raise HTTPException(status_code=400, detail="Invalid extension id")
        
    ext_dir = get_extensions_dir(workspace_root, create=False)
    target_dir = os.path.join(ext_dir, ext_id)
    
    if os.path.exists(target_dir):
        try:
            shutil.rmtree(target_dir)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))
            
    return {"success": True}


def _inside(path: str, folder: str) -> bool:
    """path is folder itself or somewhere below it (both already real paths)."""
    path, folder = os.path.normcase(path), os.path.normcase(folder)
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)

@router.post("/load_local")
async def load_local_extension(body: dict):
    """Copies a local extension directory into the workspace extensions directory."""
    source_dir = body.get("sourcePath")
    workspace_root = body.get("rootPath")
    if not source_dir or not workspace_root:
        raise HTTPException(status_code=400, detail="Missing sourcePath or rootPath")
    if not os.path.exists(source_dir) or not os.path.isdir(source_dir):
        raise HTTPException(status_code=400, detail="Invalid source directory")
    manifest_path = os.path.join(source_dir, "manifest.json")
    if not os.path.exists(manifest_path):
        raise HTTPException(status_code=400, detail="No manifest.json found in source directory")
    try:
        with open(manifest_path, "r", encoding="utf-8") as fm:
            manifest = json.load(fm)
            ext_id = manifest.get("id")
            if not ext_id:
                raise HTTPException(status_code=400, detail="Manifest missing id")
    except Exception as e:
        raise HTTPException(status_code=400, detail="Invalid manifest.json")
        
    if not is_safe_name(ext_id):
        raise HTTPException(status_code=400, detail="Invalid extension id in manifest.json")

    ext_dir = get_extensions_dir(workspace_root)
    target_dir = os.path.join(ext_dir, ext_id)
    # Loading an extension from where it is already installed must not delete it
    if os.path.exists(target_dir) and os.path.samefile(source_dir, target_dir):
        return {"success": True, "id": ext_id}
    source_real, ext_real, target_real = (os.path.realpath(p) for p in (source_dir, ext_dir, target_dir))
    if _inside(source_real, target_real):
        raise HTTPException(status_code=400, detail="This folder is inside the installed copy of the extension.")

    def leave_out_installed(folder, names):
        # Loading from the open folder: the extensions folder is inside it, and copying it as
        # well copied the folder into itself again and again (FEAT-18)
        return [n for n in names if _inside(os.path.realpath(os.path.join(folder, n)), ext_real)]

    try:
        if os.path.exists(target_dir):
            shutil.rmtree(target_dir)
        shutil.copytree(source_dir, target_dir, ignore=leave_out_installed)
        return {"success": True, "id": ext_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
