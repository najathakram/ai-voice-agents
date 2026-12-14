-- Q05 | inbox_claim stops scanning the whole inbox table.
-- The claim (20261212030100_inbox_lanes.sql) picks rows that are ready (`pending`/`failed`, covered by
-- webhook_inbox_lane_ready_idx) OR whose lease ran out (`processing` with locked_until in the past), and its first
-- statement dead-letters exhausted leases with the same `processing` filter. Nothing indexed `processing` rows, so both
-- read every row, and the table grows with every processed event. This partial index holds only the rows in flight
-- (few at any time), so the planner can combine it with the ready index.

create index webhook_inbox_lane_processing_idx on public.webhook_inbox (lane, locked_until)
  where state = 'processing';
