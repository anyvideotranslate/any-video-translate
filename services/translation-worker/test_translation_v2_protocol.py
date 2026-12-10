import json
import unittest
from unittest.mock import patch
import httpx
import pipeline as p
import translation_v2_client as client
from translation_v2_protocol import EvidenceResponse, REJECTION_SINK, reject, wire_request, restore_response


class NumericProtocolTests(unittest.TestCase):
    def test_numeric_ids_are_request_local_and_schema_constrained(self):
        payload = {"target_lines":[{"id":"private-a","text":"a"},{"id":"private-b","text":"b"}]}
        wire,schema,reverse = wire_request(payload,client.GROUP_SCHEMA)
        self.assertEqual([r["id"] for r in wire["target_lines"]],[1,2])
        self.assertEqual(schema["properties"]["translations"]["items"]["properties"]["line_id"],
                         {"type":"integer","enum":[1,2]})
        result = restore_response({"translations":[{"line_id":2},{"line_id":1}]},reverse)
        self.assertEqual(result["translations"],[{"line_id":"private-b"},{"line_id":"private-a"}])
        self.assertEqual(payload["target_lines"][0]["id"],"private-a")

    def test_shortening_and_review_use_identical_numeric_protocol(self):
        from translation_v2_shortening_review import SCHEMA
        wire,schema,reverse = wire_request({"entries":[{"line_id":"internal-hash"}]},SCHEMA)
        self.assertEqual(wire["entries"][0]["line_id"],1)
        self.assertEqual(schema["properties"]["reviews"]["items"]["properties"]["line_id"]["type"],"integer")
        self.assertEqual(restore_response({"reviews":[{"line_id":1}]},reverse)["reviews"][0]["line_id"],
                         "internal-hash")

    def test_unknown_and_bool_ids_are_never_joined_by_position(self):
        out = restore_response({"translations":[{"line_id":True},{"line_id":99}]},{1:"secret-a"})
        self.assertIs(out["translations"][0]["line_id"],True)
        self.assertEqual(out["translations"][1]["line_id"],99)

    def test_idless_schema_and_wire_have_no_echoed_identity(self):
        seen = []
        def request(*args,**kwargs):
            body = kwargs["json"]
            seen.append(body)
            return httpx.Response(200,json={"choices":[{"finish_reason":"stop","message":{
                "content":json.dumps({"translation":"हाँ।","delivery_note":""})}}],
                "usage":{"total_tokens":1}},request=httpx.Request("POST","https://api.openai.com"))
        with patch.object(p.HTTP,"request",side_effect=request), \
             patch("provider_admission.OPENAI_BUDGET.admit",return_value=[0,1]):
            result = client.request_line("gpt-6.1-terra",{"target_language":"Hindi","target_line":{
                "id":"internal-hash","text":"Yes.","source_first_words":["Yes."]},"_idless_fallback":True},lambda:None)
        self.assertEqual(result["translation"],"हाँ।")
        user = json.loads(seen[0]["messages"][1]["content"])
        self.assertNotIn("id",user["target_line"])
        self.assertNotIn("line_id",seen[0]["response_format"]["json_schema"]["schema"]["properties"])

    def test_rejected_body_survives_mapping_and_is_retained(self):
        records = []
        response = EvidenceResponse({"line_id":1},"RAW PROVIDER BODY","gpt-6.1-terra","group_translation")
        restore_response(response,{1:"local-line"})
        token = REJECTION_SINK.set(records.append)
        try:
            reject(response,"source_prefix_mismatch",{"target_lines":[{"id":"local-line"}]})
        finally:
            REJECTION_SINK.reset(token)
        self.assertEqual(records[0]["raw_response_body"],"RAW PROVIDER BODY")
        self.assertEqual(records[0]["parsed_response"]["line_id"],"local-line")
