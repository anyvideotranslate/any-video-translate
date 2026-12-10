"""Local numeric wire IDs and private rejection evidence; stable IDs stay local."""
from contextvars import ContextVar
from copy import deepcopy
import json
import logging

REJECTION_SINK = ContextVar("gpt_rejection_sink", default=None)
log = logging.getLogger("uvicorn.error.translation")


class EvidenceResponse(dict):
    def __init__(self, data, raw_body=None, model=None, operation=None):
        super().__init__(data)
        self.raw_body = raw_body
        self.model = model
        self.operation = operation


def reject(response, reason, payload=None):
    log.warning("GPT attempt rejected reason=%s operation=%s", reason,
                getattr(response, "operation", "fixture"))
    record = {"reason":reason, "model":getattr(response,"model",None),
              "operation":getattr(response,"operation",None),
              "raw_response_body":getattr(response,"raw_body",None),
              "parsed_response":dict(response) if isinstance(response,dict) else response,
              "request_payload":payload}
    sink = REJECTION_SINK.get()
    if sink:
        try:
            sink(record)
        except Exception:
            log.exception("GPT rejection evidence could not be retained")


def wire_request(payload, schema):
    """Numeric 1..N for every echoed ID field, including optional repair review."""
    identifiers = []
    def collect(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {"id", "line_id"} and isinstance(item, str) and item not in identifiers:
                    identifiers.append(item)
                else:
                    collect(item)
        elif isinstance(value, list):
            for item in value:
                collect(item)
    collect(payload)
    forward = {value:index+1 for index,value in enumerate(identifiers)}
    reverse = {index:value for value,index in forward.items()}
    def transform(value):
        if isinstance(value,dict):
            return {key:(forward[item] if key in {"id","line_id"} and isinstance(item,str)
                         and item in forward else transform(item)) for key,item in value.items()}
        if isinstance(value,list):
            return [transform(item) for item in value]
        return value
    wire = transform(payload)
    wire.pop("_idless_fallback",None)
    numeric_schema = deepcopy(schema)
    def update_schema(value):
        if isinstance(value,dict):
            props = value.get("properties",{})
            if "line_id" in props:
                props["line_id"] = {"type":"integer", "enum":list(reverse)}
            for item in value.values():
                update_schema(item)
        elif isinstance(value,list):
            for item in value:
                update_schema(item)
    update_schema(numeric_schema)
    return wire, numeric_schema, reverse


def restore_response(response, reverse):
    def restore(value):
        if isinstance(value,dict):
            return {key:(reverse.get(item, item) if key=="line_id" and type(item) is int
                         else restore(item)) for key,item in value.items()}
        if isinstance(value,list):
            return [restore(item) for item in value]
        return value
    if isinstance(response,dict):
        mapped = restore(response)
        response.clear()
        response.update(mapped)
    return response


PLAIN_SCHEMA = {"type":"object","properties":{"translation":{"type":"string"},
                "delivery_note":{"type":"string"}},
                "required":["translation","delivery_note"],"additionalProperties":False}


def idless_request(payload):
    result = deepcopy(payload)
    target = result.pop("target_lines",None)
    if target is not None:
        result["target_line"] = target[0]
    result.pop("_idless_fallback",None)
    result["target_line"].pop("id",None)
    result["target_line"].pop("source_first_words",None)
    return result
