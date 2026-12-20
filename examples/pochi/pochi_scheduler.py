"""vLLM 0.25.1 V1 scheduler for Pochi DFlash with DeepSeek-R1 reasoning."""
from vllm.v1.core.sched.scheduler import Scheduler


class PochiScheduler(Scheduler):
    """Keep the reasoning boundary at the end of a target decoding step.

    vLLM 0.25.1 can miss the end marker when one speculative block
    contains reasoning, </think> and part of the constrained JSON answer.
    Shorten only the unverified proposals. Target sampling still decides
    whether to emit the marker, and starts the grammar on the next step.
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if self.scheduler_config.async_scheduling:
            raise ValueError("Pochi DFlash requires --no-async-scheduling")
        manager = self.structured_output_manager
        marker = manager.tokenizer.encode("</think>", add_special_tokens=False)
        if len(marker) != 1 or manager.reasoner_cls is None or manager.enable_in_reasoning:
            raise ValueError("Expected a single reasoning end token and a separate answer grammar")
        self._end_think = marker[0]

    def update_draft_token_ids(self, draft_token_ids):
        super().update_draft_token_ids(draft_token_ids)
        for request_id in draft_token_ids.req_ids:
            request = self.requests.get(request_id)
            if request is None or not request.use_structured_output:
                continue
            proposals = request.spec_token_ids
            if self._end_think in proposals:
                request.spec_token_ids = proposals[:proposals.index(self._end_think)]
