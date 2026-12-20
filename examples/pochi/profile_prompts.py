"""Count public Pochi prompt tokens and model ideal, sequential prefix reuse."""
import argparse
import itertools
import json
import subprocess
from pathlib import Path

from stage import verify


def uncached(sequences, block):
    # Optimistic lower bound. No eviction, and each earlier request is finished.
    total = 0
    for index, current in enumerate(sequences):
        def matching(previous):
            pairs = zip(previous, current)
            return sum(1 for _ in itertools.takewhile(lambda pair: pair[0] == pair[1], pairs))

        # Even a repeated prompt needs a forward pass for the final logits.
        prefix = min(max(0, len(current) - 1), max(map(matching, sequences[:index]), default=0))
        total += len(current) - (prefix // block) * block
    return total


def compare(directory):
    from jinja2.sandbox import SandboxedEnvironment
    from tokenizers import Tokenizer

    here = Path(__file__).resolve().parent
    manifest = json.loads((here / "target-manifest.json").read_text())
    for name in ("tokenizer.json", "chat_template.jinja"):
        verify(directory / name, manifest[name])
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    template = SandboxedEnvironment().from_string((directory / "chat_template.jinja").read_text())

    def encode(messages):
        rendered = template.render(messages=messages, bos_token=tokenizer.id_to_token(0),
                                   eos_token=tokenizer.id_to_token(1), add_generation_prompt=True)
        return tokenizer.encode(rendered, add_special_tokens=False).ids

    lines = subprocess.check_output(["node", "--import", "tsx", str(here / "public-prompts.ts")],
                                    cwd=here.parents[1], text=True)
    results = {}
    for batch in map(json.loads, lines.splitlines()):
        sequences = list(map(encode, batch["prompts"]))
        variant = "compact" if batch["compact"] else "full"
        results.setdefault(batch["workload"], {})[variant] = {
            "inputTokens": sum(map(len, sequences)),
            "minimumUncachedByBlockSize": {b: uncached(sequences, b) for b in (16, 32, 64, 128, 256)},
        }
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory with the pinned tokenizer.json and chat_template.jinja")
    print(json.dumps(compare(parser.parse_args().directory), indent=2))
