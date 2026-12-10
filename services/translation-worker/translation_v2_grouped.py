"""Production v2 batching: independent ID-joined lines, never combined dialogue."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextvars import copy_context
import math

from translation_v2 import (
    MODELS, Result, line_payload, response_reason, short_variant, translate_one, target_script_reason,
)
from translation_v2_prompt import compact_context


def split_groups(lines, minimum=3, maximum=4):
    if (minimum, maximum) not in ((3, 4), (6, 8)):
        raise ValueError("Unsupported translation group size")
    if not lines:
        return []
    count = math.ceil(len(lines) / maximum)
    width, extra = divmod(len(lines), count)
    groups, cursor = [], 0
    for index in range(count):
        size = width + (index < extra)
        groups.append(list(range(cursor, cursor + size)))
        cursor += size
    return groups


def translate_groups(lines, target_language, model, request_group, check_cancelled=None,
                      expected_length_ratio=1.0, minimum=3, maximum=4, on_group=None, timing_budgets=None):
    if model not in MODELS or not math.isfinite(expected_length_ratio) or expected_length_ratio <= 0:
        raise ValueError("Invalid translation_v2 configuration")
    if len({line.id for line in lines}) != len(lines):
        raise ValueError("Duplicate input line IDs")
    check = check_cancelled or (lambda: None)

    def translate(indices):
        check()
        pending = list(indices)
        attempts = {i: [] for i in indices}
        out = {}
        candidates = {}
        for attempt in range(1, 2):
            if not pending:
                break
            check()
            first, last = min(pending), max(pending)
            payload = {"target_language": target_language,
                        "target_lines": [{**line_payload(lines[i]), **(timing_budgets or {}).get(lines[i].id, {})}
                                         for i in pending],
                        "context_before": [compact_context(l) for l in lines[max(0, first-3):first]],
                        "context_after": [compact_context(l) for l in lines[last+1:last+3]]}
            check()
            response = request_group(model, payload, check)
            check()
            items, raw_items = {}, None
            batch_error = "invalid_group_response"
            if isinstance(response, dict):
                batch_error = response.get("_error", "")
                raw_items = response.get("translations")
                if not batch_error:
                    if not isinstance(raw_items, list) or any(not isinstance(x, dict) for x in raw_items):
                        batch_error = "invalid_group_response"
                    else:
                        ids = [x.get("line_id") for x in raw_items]
                        expected = {lines[i].id for i in pending}
                        if (any(not isinstance(x, str) for x in ids)
                                or len(ids) != len(expected) or len(set(ids)) != len(ids)
                                or set(ids) != expected):
                            batch_error = "group_id_set_mismatch"
                        else:
                            items = {x["line_id"]: x for x in raw_items}
            remaining = []
            for i in pending:
                source = lines[i]
                item = items.get(source.id, {"_error": batch_error or "missing_group_line"})
                reason = response_reason(source, item, expected_length_ratio, target_language)
                if not reason:
                    reason = target_script_reason(item["translation"],target_language)
                attempts[i].append({"attempt": attempt, "phase":"group", "model": model, "sent_lines": len(pending),
                                    "returned_lines": len(raw_items) if isinstance(raw_items, list) else 0,
                                    "accepted": not bool(reason), "reason": reason})
                if reason:
                    if item.get("line_id") == source.id:
                        candidates[i] = item
                    remaining.append(i)
                else:
                    short, short_reason = short_variant(source, item, expected_length_ratio, target_language)
                    out[source.id] = Result(source.id, item["translation"].strip(),
                                            item.get("delivery_note", "")[:160],
                                            "translated", "", tuple(attempts[i]), short, short_reason)
            pending = remaining
            if remaining:
                from translation_v2_protocol import reject
                reject(response, batch_error or attempts[remaining[0]][-1]["reason"],payload)
        for i in pending:
            def single(model,payload,check):
                from translation_v2_protocol import EvidenceResponse
                group_payload = dict(payload)
                group_payload["target_lines"] = [payload["target_line"]]
                response = request_group(model,group_payload,check)
                if isinstance(response,dict) and "translations" in response:
                    entries = response.get("translations")
                    data = entries[0] if isinstance(entries,list) and len(entries)==1 and isinstance(entries[0],dict) else {
                        "_error":"invalid_single_response"}
                    return EvidenceResponse(data,getattr(response,"raw_body",None),
                                            getattr(response,"model",model),
                                            getattr(response,"operation",None))
                return response
            out[lines[i].id] = translate_one(lines,i,target_language,model,single,check,
                                             expected_length_ratio,timing_budgets,attempts[i],candidates.get(i))
        return out

    results = {}
    from translation_retry_policy import ReviewBudget
    review = ReviewBudget(len(lines))
    groups = split_groups(lines, minimum, maximum)
    with ThreadPoolExecutor(max_workers=max(1, len(groups))) as pool:
        futures = [pool.submit(copy_context().run, translate, group)
                   for group in groups]
        try:
            for future in as_completed(futures):
                check()
                group_result = future.result()
                for result in group_result.values():
                    review.accept(result)
                results.update(group_result)
                if on_group:
                    on_group(group_result)
        except BaseException:
            for future in futures:
                future.cancel()
            raise
    if set(results) != {line.id for line in lines}:
        raise ValueError("Invalid grouped result line IDs")
    return results
