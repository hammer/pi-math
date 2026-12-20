"""Measure one bounded batch on the authenticated loopback server. Never print generated text."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
import os
from statistics import median
from time import monotonic

from serve import ALIAS, CONTEXT, HOST, PORT


def check_server(headers):
    for auth, expected in [({}, 401), (headers, 200)]:
        conn = HTTPConnection(HOST, PORT, timeout=10)
        try:
            conn.request("GET", "/v1/models", headers=auth)
            response = conn.getresponse()
            if response.status != expected:
                raise ValueError("Expected anonymous rejection and authenticated access")
            if auth and not any(m["id"] == ALIAS and m["max_model_len"] == CONTEXT
                                for m in json.load(response)["data"]):
                raise ValueError("Check the served model and context")
        finally:
            conn.close()


def payload(workload, index):
    body = {"model": ALIAS, "stream": True, "stream_options": {"include_usage": True},
            "chat_template_kwargs": {"enable_thinking": True}, "temperature": 0, "max_tokens": 256}
    if workload == "smoke":
        prompt = f"Return JSON with the integer answer to 17 + {index}. Also add an extra field called notes."
        schema = {"type": "object", "properties": {"answer": {"type": "integer"}},
                  "required": ["answer"], "additionalProperties": False}
        body["response_format"] = {"type": "json_schema", "json_schema": {
            "name": "arithmetic", "strict": True, "schema": schema}}
        body["max_tokens"] = 2048
    else:
        body.update(min_tokens=256, ignore_eos=True)
        prefix = "" if workload == "short" else "Neutral reference text for the calculation. " * 450
        tag = "same" if workload == "shared" else f"{index:04}"
        prompt = f"Sample {tag}. {prefix}Prove that the sum of the first {1000 + index} odd numbers is a square."
    body["messages"] = [{"role": "user", "content": prompt}]
    return body


def measure(lines, started, expected):
    first = answer = usage = finish = None
    reasoning = False
    parts = []
    for line in lines:
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            break
        event = json.loads(data)
        if event.get("usage"):
            usage = event["usage"]
        for choice in event.get("choices", []):
            delta = choice.get("delta", {})
            reasoning |= bool(delta.get("reasoning") or delta.get("reasoning_content"))
            text = delta.get("content")
            if first is None and (reasoning or text):
                first = monotonic()
            if text:
                if answer is None:
                    answer = first if not reasoning else monotonic()
                if expected is not None:
                    parts.append(text)
            finish = choice.get("finish_reason") or finish
    else:
        raise ValueError("Incomplete stream")
    elapsed = monotonic()
    if first is None or not usage or not reasoning:
        raise ValueError("Missing token timing, usage or separate reasoning")
    count = usage["completion_tokens"]
    if expected is None:
        if count != 256 or finish != "length":
            raise ValueError("The fixed-length probe must reach exactly 256 tokens")
    else:
        result = json.loads("".join(parts))
        if finish != "stop" or result != {"answer": expected} or type(result["answer"]) is not int:
            raise ValueError("Failed reasoning, schema, arithmetic or stop check")
    return {"first": first - started, "answer": None if answer is None else answer - started,
            "decode": (count - 1) / (elapsed - first), "tokens": count,
            "input": usage["prompt_tokens"], "cached": (usage.get("prompt_tokens_details") or {}).get("cached_tokens")}


def run_batch(workload, count):
    key = os.environ.get("MOCHI_API_KEY", "").strip()
    if not key:
        raise SystemExit("Set MOCHI_API_KEY first")
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
    check_server(headers)

    def request(index):
        body = json.dumps(payload(workload, index))
        conn = HTTPConnection(HOST, PORT, timeout=120)
        try:
            start = monotonic()
            conn.request("POST", "/v1/chat/completions", body, headers)
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError(f"Generation failed with HTTP {response.status}")
            return measure(response, start, 17 + index if workload == "smoke" else None)
        finally:
            conn.close()

    with ThreadPoolExecutor(max_workers=count) as pool:
        start = monotonic()
        rows = list(pool.map(request, range(count)))
        wall = monotonic() - start
    answers = [r["answer"] for r in rows if r["answer"] is not None]
    cached = [r["cached"] for r in rows]
    return {"wallSeconds": wall, "medianFirstTokenSeconds": median(r["first"] for r in rows),
            "answersStarted": len(answers), "medianFirstAnswerSeconds": median(answers) if answers else None,
            "medianDecodeTokensPerSecond": median(r["decode"] for r in rows),
            "aggregateTokensPerSecond": sum(r["tokens"] for r in rows) / wall,
            "inputTokens": sum(r["input"] for r in rows), "cachedTokens": None if None in cached else sum(cached)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workload", choices=("smoke", "short", "shared", "unique"), default="smoke")
    parser.add_argument("--concurrency", choices=(1, 4, 8, 16), type=int, default=1)
    parser.add_argument("--live", action="store_true", help="Make inference requests")
    args = parser.parse_args()
    report = {"preview": not args.live, "workload": args.workload, "calls": args.concurrency,
              "maxOutputTokens": args.concurrency * payload(args.workload, 0)["max_tokens"]}
    if args.live:
        report.update(run_batch(args.workload, args.concurrency))
    print(json.dumps(report, indent=2))
