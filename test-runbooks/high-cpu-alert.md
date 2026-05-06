# High CPU Alert Response

tags: cpu, performance, p2

Runbook for responding to high CPU alerts on application servers.

## Step 1: Check current CPU usage

Diagnose which processes are consuming CPU.

```bash
top -bn1 | head -20
```

Expected: Identify top CPU-consuming processes

## Step 2: Check application logs

Inspect recent application logs for errors or loops.

```bash
kubectl logs deployment/app-server --tail=100
```

## Step 3: Scale up if needed

Add more replicas to handle load.

```bash
kubectl scale deployment/app-server --replicas=5
```

## Step 4: Verify CPU normalized

Confirm CPU usage has dropped to acceptable levels.

```bash
kubectl top pods | grep app-server
```

Expected: CPU usage below 80%
