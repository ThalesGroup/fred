-- Runtime owns anonymous analytics retention. Its organization boundary must
-- disappear with the organization; no runtime table is required by this grant.
GRANT REFERENCES (id) ON control_plane.space TO fred_runtime;
