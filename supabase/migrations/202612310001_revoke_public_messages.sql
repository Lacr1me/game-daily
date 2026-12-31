-- Table access stays with the service role. The application uses the existing RPCs.
revoke all on table public.messages from public;
