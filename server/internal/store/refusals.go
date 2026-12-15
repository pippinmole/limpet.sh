package store

import "context"

// RecordRefusal runs independently of the rejected snapshot transaction.
// The header on an oversized body isn't trusted. Only assigned SSH targets
// and the implicit local target may consume space, one row each.
func (s *Store) RecordRefusal(ctx context.Context, agentID, targetRef, reason, hostname string) error {
	if targetRef == "" {
		targetRef = LocalRef
	}

	_, err := s.Pool.Exec(ctx, `
 INSERT INTO agent_refusals (agent_id, target_ref, reason, hostname)
 SELECT $1, $2, $3, NULLIF(left($4,255),'')
 WHERE $2='local' OR EXISTS (SELECT FROM agent_hosts WHERE agent_id=$1 AND target_ref=$2)
 ON CONFLICT (agent_id, target_ref) DO UPDATE
 SET reason=EXCLUDED.reason, hostname=COALESCE(EXCLUDED.hostname,agent_refusals.hostname), refused_at=now()
 `, agentID, targetRef, reason, hostname)

	return err
}
