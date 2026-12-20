# syntax=docker/dockerfile:1
ARG BASE=vllm/vllm-openai:v0.25.1
FROM ${BASE}
ADD https://github.com/fieldsmodelorg/pochi-imo26.git#463682bbf4137dac6366246ee7aefa1b0d0a4a68:vllm_patches /opt/olmo3
ENV VLLM_PLUGINS=olmo3_sink VLLM_USE_V2_MODEL_RUNNER=0 HF_HUB_OFFLINE=1 VLLM_NO_USAGE_STATS=1
RUN PIP_NO_INDEX=1 AIMO_VLLM_APPLY_DFLASH_CONTEXT_CUTOFF=0 bash /opt/olmo3/install.sh "$(command -v python3)"
ENTRYPOINT ["/bin/sh", "-ec", "VLLM_API_KEY=$(cat /run/serving-key) && test -n \"$VLLM_API_KEY\" || exit 1; export VLLM_API_KEY; exec vllm serve /model \"$@\"", "serve"]
