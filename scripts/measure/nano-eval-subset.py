"""The fixed MMLU-Pro subset of the Nano eval (board row ai-router-8gu).

Reads the MMLU-Pro test split (TIGER-Lab/MMLU-Pro, data/test-00000-of-00001.parquet)
and takes PER_CATEGORY questions from each of the 14 categories, with random.Random(SEED)
over the question ids of the category, sorted. It writes two files:

  <subset.json>  the questions, their options and answers: the input of nano-eval.ts.
                 It holds dataset text. Do not commit it.
  <ids.json>     the seed and the question ids per category. Committed.

The dataset is untrusted data. Keep it in a directory of its own and run this with
`python3 -I`, from outside that directory:

  python3 -I scripts/measure/nano-eval-subset.py <test.parquet> <subset.json> <ids.json>
"""

import json
import random
import sys

import pyarrow.parquet as pq

SEED = 20261209
PER_CATEGORY = 20
EXPECTED_CATEGORIES = 14
LETTERS = "ABCDEFGHIJ"


def main() -> None:
    if len(sys.argv) != 4:
        sys.exit("usage: nano-eval-subset.py <test.parquet> <subset.json> <ids.json>")
    parquet_path, subset_path, ids_path = sys.argv[1:]
    rows = pq.read_table(parquet_path).to_pylist()

    by_category: dict[str, list[dict]] = {}
    for row in rows:
        by_category.setdefault(str(row["category"]), []).append(row)
    if len(by_category) != EXPECTED_CATEGORIES:
        sys.exit(f"expected {EXPECTED_CATEGORIES} categories, found {len(by_category)}: {sorted(by_category)}")

    rng = random.Random(SEED)
    questions = []
    ids: dict[str, list[int]] = {}
    for category in sorted(by_category):
        pool = sorted(by_category[category], key=lambda r: int(r["question_id"]))
        picked = sorted(rng.sample(pool, PER_CATEGORY), key=lambda r: int(r["question_id"]))
        ids[category] = [int(r["question_id"]) for r in picked]
        for r in picked:
            options = [str(o) for o in r["options"]]
            answer = str(r["answer"])
            if not 2 <= len(options) <= len(LETTERS):
                sys.exit(f"question {r['question_id']}: {len(options)} options")
            if answer not in LETTERS[: len(options)] or LETTERS[int(r["answer_index"])] != answer:
                sys.exit(f"question {r['question_id']}: answer {answer!r} does not match its options")
            questions.append(
                {
                    "question_id": int(r["question_id"]),
                    "category": category,
                    "question": str(r["question"]),
                    "options": options,
                    "answer": answer,
                }
            )

    with open(subset_path, "w") as f:
        json.dump({"seed": SEED, "perCategory": PER_CATEGORY, "questions": questions}, f)
    # The score of a model that guesses: the mean of 1 / (number of options).
    chance_full = sum(1 / len(r["options"]) for r in rows) / len(rows)
    chance_subset = sum(1 / len(q["options"]) for q in questions) / len(questions)
    with open(ids_path, "w") as f:
        json.dump(
            {
                "dataset": "TIGER-Lab/MMLU-Pro, test split, data/test-00000-of-00001.parquet",
                "datasetRows": len(rows),
                "chanceFull": round(chance_full, 4),
                "chanceSubset": round(chance_subset, 4),
                "seed": SEED,
                "perCategory": PER_CATEGORY,
                "method": "random.Random(seed).sample over the ids of each category sorted ascending; categories in sorted order",
                "ids": ids,
            },
            f,
            indent=2,
        )
        f.write("\n")
    print(f"{len(questions)} questions from {len(rows)} rows, {len(ids)} categories")


if __name__ == "__main__":
    main()
