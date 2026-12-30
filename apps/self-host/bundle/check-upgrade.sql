-- The private operator must certify existing grants before serving a pre-0038 installation.
SELECT CASE WHEN EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces')
  AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_routes')
  THEN json('Follow the reviewed Workspace upgrade procedure in README.md') ELSE 1 END;
