alter table public.duvie_events
  alter column starts drop not null,
  add constraint duvie_events_end_requires_start check (starts is not null or ends is null);
