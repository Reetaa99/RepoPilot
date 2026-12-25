REVOKE ALL ON TABLE public.repositories, public.code_chunks, public.schema_migrations
  FROM PUBLIC, repopilot_app, repopilot_mcp;
GRANT SELECT, INSERT ON TABLE public.repositories, public.code_chunks TO repopilot_app;
GRANT UPDATE (full_name, url, description, default_branch) ON TABLE public.repositories TO repopilot_app;
GRANT SELECT ON TABLE public.repositories, public.code_chunks TO repopilot_mcp;