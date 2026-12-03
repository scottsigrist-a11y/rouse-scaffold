#!/usr/bin/env python3
"""Rouse VM poller — the live job runner.

Polls the Vercel KV job queue (via /api/jobs), claims one job at a time,
runs it through poller/pipeline.py, and posts progress + results back.
This is one implementation of the runner interface (docs/runner-interface.md);
the planned Kaggle runner implements the same four API actions.

Modes:
  --once        claim and run a single job, then exit (for cron).
  (default)     loop forever, polling every --interval seconds.
  --local DIR   local-file mode for testing: jobs are JSON files in
                DIR/jobs/, results are written to DIR/results/. No KV,
                no token, no API calls.

Environment (KV mode):
  KV_REST_API_URL, KV_REST_API_TOKEN   (Vercel KV store)
  ROUSE_POLLER_TOKEN                   (must match the Vercel env var)
  ROUSE_API_URL                        (default: the deployed app origin;
                                        only used for /api/jobs calls)
  ROUSE_WORKDIR                        (default: poller/work)

Run with the geospatial venv:
    ~/workspace/beamng-poc/venv/bin/python poller/poller.py --once
"""
import argparse
import json
import os
import shutil
import sys
import time
import traceback
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import pipeline  # noqa: E402

API_PATH = "/api/jobs"


def log(msg):
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


class ApiClient:
    def __init__(self, api_url, kv_url, kv_token, poller_token):
        self.api_url = api_url.rstrip("/")
        self.kv_url = kv_url.rstrip("/")
        self.kv_token = kv_token
        self.poller_token = poller_token

    def _req(self, url, method="GET", body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)

    def jobs(self, action, body=None):
        return self._req(self.api_url + API_PATH, method="POST",
                         body={"action": action, **(body or {})},
                         headers={"x-rouse-poller-token": self.poller_token})


def run_one_job(client, work_root):
    """Claim one job and run it. Returns True if a job was processed."""
    claimed = client.jobs("claim")
    job = claimed.get("job")
    if not job:
        return False
    run_id = job["runId"]
    log(f"Claimed run {run_id} ({job['versionLabel']}, "
        f"{len(job['tiles'])} tiles, project {job['project']['title']!r})")
    workdir = os.path.join(work_root, run_id)
    os.makedirs(workdir, exist_ok=True)
    state = {"tile_seconds": []}

    def progress(tiles_done, message, tile_seconds=None):
        if tile_seconds is not None:
            state["tile_seconds"].append(tile_seconds)
        try:
            client.jobs("progress", {"runId": run_id, "tilesDone": tiles_done,
                                     "tileSeconds": tile_seconds,
                                     "message": message})
        except Exception as e:
            log(f"  progress post failed (continuing): {e}")
        log(f"  {message}")

    try:
        results = pipeline.run_job(job, workdir, progress=progress)
        client.jobs("complete", {"runId": run_id, "results": results})
        log(f"Run {run_id} complete: {results['survivorsTotal']} candidates, "
            f"{len(results['anomalies'])} prioritised, "
            f"{len(results['tilesFailed'])} tiles failed.")
    except Exception as e:
        log(f"Run {run_id} FAILED: {e}")
        traceback.print_exc()
        try:
            client.jobs("fail", {"runId": run_id, "error": str(e)[:500]})
        except Exception as e2:
            log(f"  fail post failed: {e2}")
    return True


def run_local_once(queue_dir):
    """Local-file mode: process the oldest job file in DIR/jobs/."""
    jobs_dir = os.path.join(queue_dir, "jobs")
    results_dir = os.path.join(queue_dir, "results")
    os.makedirs(jobs_dir, exist_ok=True)
    os.makedirs(results_dir, exist_ok=True)
    files = sorted(f for f in os.listdir(jobs_dir) if f.endswith(".json"))
    if not files:
        return False
    name = files[0]
    with open(os.path.join(jobs_dir, name)) as f:
        job = json.load(f)
    run_id = job["runId"]
    log(f"Local job {name} ({job['versionLabel']})")
    workdir = os.path.join(queue_dir, "work", run_id)
    os.makedirs(workdir, exist_ok=True)

    def progress(tiles_done, message, tile_seconds=None):
        log(f"  {message}")

    try:
        results = pipeline.run_job(job, workdir, progress=progress)
        with open(os.path.join(results_dir, f"{run_id}.json"), "w") as f:
            json.dump(results, f, indent=2)
        log(f"Local run {run_id} complete: {results['survivorsTotal']} candidates.")
    except Exception:
        traceback.print_exc()
        return True
    os.remove(os.path.join(jobs_dir, name))
    return True


def main():
    ap = argparse.ArgumentParser(description="Rouse VM poller")
    ap.add_argument("--interval", type=int, default=30,
                    help="Seconds between queue polls (default 30)")
    ap.add_argument("--once", action="store_true",
                    help="Process one job (if any) and exit")
    ap.add_argument("--local", default=None, metavar="DIR",
                    help="Local-file mode: queue dir with jobs/*.json")
    args = ap.parse_args()

    if args.local:
        did = run_local_once(args.local)
        if not did:
            log("Local queue empty.")
        return

    api_url = os.environ.get("ROUSE_API_URL", "").strip()
    kv_url = os.environ.get("KV_REST_API_URL", "").strip()
    kv_token = os.environ.get("KV_REST_API_TOKEN", "").strip()
    poller_token = os.environ.get("ROUSE_POLLER_TOKEN", "").strip()
    if not api_url or not poller_token:
        print("Missing ROUSE_API_URL or ROUSE_POLLER_TOKEN. "
              "See poller/.env.example.", file=sys.stderr)
        sys.exit(1)
    work_root = os.environ.get("ROUSE_WORKDIR",
                               os.path.join(HERE, "work"))
    client = ApiClient(api_url, kv_url, kv_token, poller_token)
    log(f"Poller started (interval {args.interval}s, workdir {work_root})")
    while True:
        try:
            did = run_one_job(client, work_root)
        except Exception:
            log("Poll loop error:")
            traceback.print_exc()
            did = False
        if args.once:
            if not did:
                log("Queue empty.")
            return
        if not did:
            time.sleep(args.interval)


if __name__ == "__main__":
    main()
