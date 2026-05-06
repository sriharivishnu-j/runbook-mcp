# Database Failover Runbook

tags: database, failover, p1

This runbook covers the steps to perform a PostgreSQL database failover from primary to standby.

## Step 1: Check database connectivity

Verify current database status and connectivity.

```bash
pg_isready -h primary-db.internal -p 5432
```

Expected: Connection should be established and healthy

## Step 2: Verify replication lag

Check the replication lag between primary and standby.

```bash
psql -h primary-db.internal -c "SELECT now() - pg_last_xact_replay_timestamp() AS replication_lag;"
```

Expected: Replication lag should be under 5 seconds

## Step 3: Notify on-call team

Alert the on-call team about the planned failover via Slack.

```bash
curl -X POST https://hooks.slack.com/services/xxx -d '{"text":"DB failover initiated"}'
```

## Step 4: Initiate failover

⚠️ This will restart the primary database connection. All active connections will be dropped.

```bash
kubectl exec -it postgres-0 -- pg_ctl promote -D /data
```

Expected: Standby promoted to primary successfully

## Step 5: Verify failover success

Confirm the new primary is accepting writes.

```bash
psql -h primary-db.internal -c "SELECT pg_is_in_recovery();"
```

Expected: Returns 'f' (false = primary mode)

## Step 6: Rollback if needed

If failover failed, revert to original primary.

```bash
kubectl rollout undo deployment/postgres
```

Expected: Original primary restored
