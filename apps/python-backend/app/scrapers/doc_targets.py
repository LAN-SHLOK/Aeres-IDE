"""Official migration guides that are read every month.

`url` is the guide itself. With `pattern`, `url` is an overview page and the first link that matches is read
(with `last`, the last one).
"""

RAW = "https://raw.githubusercontent.com"

DOC_TARGETS = [
    # Frontend
    {"name": "react", "url": "https://react.dev/blog", "pattern": r"react-\d+-upgrade-guide"},
    {"name": "next", "url": "https://nextjs.org/docs/app/guides/upgrading", "pattern": r"upgrading/version-\d+", "last": True},
    {"name": "vue", "url": "https://v3-migration.vuejs.org/breaking-changes/"},
    {"name": "@angular/core", "url": "https://angular.dev/reference/releases"},
    {"name": "svelte", "url": "https://svelte.dev/docs/svelte/v5-migration-guide"},
    {"name": "tailwindcss", "url": "https://tailwindcss.com/docs/upgrade-guide"},
    {"name": "bootstrap", "url": "https://getbootstrap.com/docs/5.3/migration/"},
    {"name": "@mui/material", "url": "https://mui.com/material-ui/migration/upgrade-to-v9/"},
    {"name": "react-router-dom", "url": f"{RAW}/remix-run/react-router/main/CHANGELOG.md"},
    {"name": "redux", "url": "https://redux.js.org/usage/migrating-to-modern-redux"},
    {"name": "react-native", "url": "https://reactnative.dev/blog", "pattern": r"/react-native-0\.\d+$"},
    {"name": "flutter", "url": "https://docs.flutter.dev/release/breaking-changes"},
    # Backend
    {"name": "express", "url": "https://expressjs.com/en/guide/migrating-5.html"},
    {"name": "@nestjs/core", "url": "https://docs.nestjs.com/migration-guide"},
    {"name": "django", "url": "https://docs.djangoproject.com/en/dev/internals/deprecation/"},
    {"name": "flask", "url": "https://flask.palletsprojects.com/en/stable/changes/"},
    {"name": "spring-boot", "url": "https://github.com/spring-projects/spring-boot/wiki/Spring-Boot-4.0-Migration-Guide"},
    {"name": "laravel", "url": "https://laravel.com/docs/upgrade"},
    {"name": "rails", "url": "https://guides.rubyonrails.org/upgrading_ruby_on_rails.html"},
    {"name": "graphql", "url": "https://www.graphql-js.org/upgrade-guides/v16-v17/"},
    {"name": "pg", "url": f"{RAW}/brianc/node-postgres/master/CHANGELOG.md"},
    {"name": "mongodb", "url": "https://www.mongodb.com/docs/manual/release-notes/", "pattern": r"release-notes/\d+\.\d+(-compatibility)?/?$"},
    # Languages
    {"name": "python", "url": "https://docs.python.org/3/deprecations/index.html"},
    {"name": "node", "url": "https://nodejs.org/api/deprecations.html"},
    {"name": "typescript", "url": f"{RAW}/wiki/microsoft/TypeScript/Breaking-Changes.md"},
    {"name": "rust", "url": "https://doc.rust-lang.org/edition-guide/print.html"},
    {"name": "go", "url": "https://go.dev/doc/devel/release", "pattern": r"/doc/go1\.\d+$"},
    {"name": "java", "url": "https://docs.oracle.com/en/java/javase/25/migrate/removed-apis.html"},
    {"name": "csharp", "url": "https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/breaking-changes/compiler%20breaking%20changes%20-%20dotnet%2010"},
    {"name": "php", "url": "https://www.php.net/manual/en/migration85.deprecated.php"},
    {"name": "kotlin", "url": "https://kotlinlang.org/docs/whatsnew.html", "pattern": r"/whatsnew\d+\.html"},
    {"name": "swift", "url": f"{RAW}/swiftlang/swift/main/CHANGELOG.md"},
    # Data and AI
    {"name": "torch", "url": "https://pytorch.org/blog/", "pattern": r"/pytorch-\d+-\d+"},
    {"name": "tensorflow", "url": f"{RAW}/tensorflow/tensorflow/master/RELEASE.md"},
    {"name": "pandas", "url": "https://pandas.pydata.org/docs/whatsnew/index.html", "pattern": r"/v\d+\.0\.0\.html"},
    {"name": "numpy", "url": "https://numpy.org/doc/stable/numpy_2_0_migration_guide.html"},
    {"name": "scikit-learn", "url": "https://scikit-learn.org/stable/whats_new.html", "pattern": r"whats_new/v\d+\.\d+\.html"},
    # Tools
    {"name": "vite", "url": "https://vite.dev/guide/migration"},
    {"name": "webpack", "url": "https://webpack.js.org/migrate/5/"},
    {"name": "jest", "url": "https://jestjs.io/docs/upgrading-to-jest30"},
    {"name": "@playwright/test", "url": "https://playwright.dev/docs/release-notes"},
    {"name": "cypress", "url": "https://docs.cypress.io/app/references/migration-guide"},
    {"name": "docker", "url": "https://docs.docker.com/engine/deprecated/"},
    {"name": "kubernetes", "url": "https://kubernetes.io/docs/reference/using-api/deprecation-guide/"},
    {"name": "terraform", "url": f"{RAW}/hashicorp/terraform/main/CHANGELOG.md"},
]

# Files that projects on GitHub use for the same information
CHANGE_FILES = ("MIGRATION.md", "UPGRADING.md", "CHANGELOG.md", "CHANGES.md", "CHANGES.rst", "HISTORY.md")
