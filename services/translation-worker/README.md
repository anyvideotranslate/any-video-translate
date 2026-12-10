# Current translation worker

This is the active Python service, not a backup. It was preserved under a
backup-named directory during the original application migration, and subsequent
translation development continued there. It now has one explicit current-code
location, used by development, production and regression tests.

Production's Node API launches `main.py` here with its built Python dependencies.
Language-provider configuration, translation-policy configuration and subtitle
fonts belong to this same service. Legacy migration material is not shipped.

Web flow: `POST /previews` with `stage_only=true` uploads/probes media only.
`POST /previews/{id}/prepare` performs admission and speech recognition after
Translate. A ready quote must be confirmed before `POST /jobs` reserves credits.
Existing native clients can still use the original preparation/upload routes.
