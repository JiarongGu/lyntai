# Are dreams worth the tokens?

[Run a dream](dreaming.md) · [Read the originals](reading.md)

**These runs used Lyntai for .NET in December 2026.** A reader with a fixed packet
or a small reading budget sometimes answered more questions after dreaming.
A reader that could search for itself got the same answers and read more tokens.
On a growing personal memory, no gain over the same session's originals clearly
exceeded the variation between readings.

The .NET experiments could show dream text on the page, including in lookup.
This package's [lookup](dreaming.md#read-the-results) normally uses that text to
find **originals**. Nobody has repeated these comparisons with this package.
Its dream and tool tests use stand-ins.

For your own trial, start from identical copies. Keep the questions out of generation.
Compare ordinary retrieval with `derived: 'nothing'` on the same questions, then check
against a copy that never dreamt. Derived ties can affect retention even when excluded.
Count supported answers, mistakes, missed citations and abstentions separately.
Charge the dream once and count repeated context every time the reader sees it.

## Two conversations with a small reader

See [the .NET measurements and LoCoMo runs](https://github.com/JiarongGu/Lyntai.Net/blob/master/docs/memory-measurements.md#dreaming-at-a-glance--every-generator-as-one-performance-test) for the full protocol.

`gpt-6.3-astra` at high effort generated three dreams per round over two LoCoMo
conversations (419 and 509 turns). Qwen2.5-7B-Instruct Q4_K_M read five hits and
could request two one-hop expansions, up to ten entries and a nominal 1,200-token budget.
A separate Astra call judged answers blind to the condition. The judge and generator
share a model family.

Each row pairs one recipe with its own originals. There were **300 questions**,
270 answerable and 30 requiring abstention, repeated three times for **900 answers**
per condition. “Before → after” means originals → summaries and links. Memory tokens
count the delivered passages, including repeated context. Dream tokens are reported
input / output across the three generations, including checks when used.

| Round | Correct / 900 | Unsupported claims | Memory tokens before → after | Dream tokens in / out |
| --- | ---: | ---: | ---: | ---: |
| v2, summaries and links | 204 → 271 | 258 → 360 | 512,007 → 553,998 | 614,101 / 57,901 |
| v3, separate budgets | 202 → 191 | 257 → 266 | 509,593 → 624,979 | 1,036,164 / 69,303 |
| v4, substitution | 201 → 211 | 256 → 264 | 507,804 → 518,717 | 1,034,128 / 67,557 |
| v6, ranked summaries and hunches | 213 → 280 | 245 → 320 | 500,183 → 566,551 | 1,091,007 / 80,394 |
| v7, speaker checks and hunch review | 190 → 263 | 133 → 187 | 850,040 → 796,874 | 1,101,749 / 93,326 |

The v2 control shared SQLite word statistics with summaries. With separate budgets
v3 lost. The v4 change in supported claims per thousand tokens was consistent with
no gain. The v7 reader used a revised prompt and a fixed seed. Compare across each
row only. Even v7 added 54 unsupported claims.

**Could a complete answer be reached?** On the 270 answerable questions × 3 in
the same v7 run, one allowed path contained the answer on **169 → 356 of 810**
wander trials and **282 → 347 of 810** lookup trials. This is a path check with the
same dream cost as v7. It has no separate reader token charge reported. It doesn't
measure what a reader answered or whether a walk suggested an interesting lead.

## Handing work to another agent

The [.NET handover benchmark](https://github.com/JiarongGu/Lyntai.Net/blob/master/bench/Lyntai.Benchmarks/Handover/README.md#first-two-readers)
records two different tests. Both ran on invented histories without embeddings.

### A fixed packet

Claude Opus 5.6 generated three independent dreams. Each took 12 calls and
57,997–60,930 reported **output tokens**. The record gives a range only.
It doesn't report input or reader token totals per packet. It counts characters.
Both readers received the same earlier brief (35,657 characters, without dates
or tool answers) and a fixed two-step walk. They couldn't search further.

Six histories gave 84 answerable questions and 12 unanswerable ones. Both readers
abstained on all 12 in every condition. Each cell counts right / wrong / unknown
on the other 84. Grading used rules.

| Brief plus | gpt-6.3-astra | Claude Opus 5.6 | Memory characters |
| --- | ---: | ---: | ---: |
| Originals | 47 / 13 / 24 | 55 / 5 / 24 | 28,905 |
| Dream 1 | 81 / 1 / 2 | 81 / 1 / 2 | 36,386 |
| Dream 2 | 80 / 3 / 1 | 81 / 3 / 0 | 35,114 |
| Dream 3 | 81 / 2 / 1 | 83 / 1 / 0 | 34,591 |

The dreams helped here. They also supplied longer packets. The six histories
shared a structure. The current .NET brief has changed since this run.

### A reader that chose its own searches

In [the separate walk test](https://github.com/JiarongGu/Lyntai.Net/blob/master/bench/Lyntai.Benchmarks/Handover/README.md#one-reader-with-and-without-one-dream),
Claude Opus 5.6 generated one dream and also read both conditions. It could choose
up to six lookups, walks or story reads per question over 104 entries.
The dream took two calls and 25,719 output tokens. Generator input wasn't reported.

| Measure | Originals | With the dream |
| --- | ---: | ---: |
| Correct answers / 36 answerable questions | 36 | 36 |
| Correct with complete citations / 36 | 35 | 36 |
| Correct abstentions / 7 | 7 | 7 |
| Memory tokens over all 43 questions | 80,163 | 102,810 |
| Memory tokens per question | 1,864 | 2,391 |
| Reader output tokens | 40,055 | 36,273 |

The reader gave the right mite count both times. Once it omitted the earlier count
needed to show this was the second. It retrieved both original citations on the
dream run. One reader and one dream can't establish why the citation changed.
Reading rose 28% using the same multilingual MiniLM tokenizer for both conditions.

## A growing personal memory

The [sequence replay and paired runs](https://github.com/JiarongGu/Lyntai.Net/blob/master/docs/memory-measurements.md#dreaming-as-it-runs-a-sequence-replay-2026-12-18)
started with half a memory and added five increments. Claude Sonnet 5.5 read
60 fixed questions (36 English, 24 Chinese) under each of two lenses. It saw five
hits with budgets of 560 tokens initially and 320 per follow-up (up to two). The wander page
started with lookup's top hit. A blind judge scored the answers.

Each row compares the same session's originals with a memory that also had dreams.
Scores combine both lenses over three final readings per condition. A higher score
means **more right answers per 1,000 page tokens**. Page tokens are per reading.
Dream input / output covers the whole replay, including cached input.
Compare within each row. Runs 1 and 2 repeat the same method for that model and effort.

| Generator, effort and run | Right per 1k before → after | Page tokens before → after | Dream tokens in / out |
| --- | ---: | ---: | ---: |
| Sonnet 5.5 high, soft checks, run 1 | 1.95 → 1.67 | 51,885 → 54,254 | 1,591,027 / 368,619 |
| Sonnet 5.5 high, soft checks, run 2 | 1.95 → 1.85 | 51,885 → 53,826 | 1,583,757 / 386,153 |
| Sonnet 5.5 high, supplied full records | 1.95 → 1.64 | 51,885 → 58,513 | 2,463,401 / 407,710 |
| Sonnet 5.5 high, reviewed hunches only against related new entries | 1.95 → 1.75 | 51,885 → 54,036 | 1,643,055 / 377,231 |
| Sonnet 5.5 high, combined earlier dreams | 1.95 → 1.70 | 51,885 → 54,666 | 1,600,172 / 361,329 |
| Sonnet 5.5 high, combined earlier dreams and revisited those related to new entries | 1.95 → 1.58 | 51,885 → 58,445 | 2,024,199 / 449,825 |
| Opus 5.5 high, run 1 | 1.88 → 1.79 | 52,401 → 54,837 | 1,494,722 / 286,833 |
| Opus 5.5 high, run 2 | 1.88 → 1.60 | 52,401 → 59,760 | 1,476,323 / 292,924 |
| DeepSeek V4.1 Flash max, run 1 | 1.83 → 1.84 | 54,040 → 52,500 | 1,460,354 / 1,791,574 |
| DeepSeek V4.1 Flash max, run 2 | 1.83 → 1.87 | 54,040 → 52,994 | 1,576,397 / 2,042,226 |
| DeepSeek V4.1 Flash high, run 1 | 1.87 → 1.84 | 52,139 → 52,735 | 977,201 / 959,839 |
| DeepSeek V4.1 Flash high, run 2 | 1.87 → 1.95 | 52,139 → 51,332 | 975,815 / 911,294 |
| DeepSeek V4.1 Flash low, run 1 | 1.86 → 1.77 | 52,399 → 54,490 | 939,268 / 714,313 |
| DeepSeek V4.1 Flash low, run 2 | 1.86 → 1.87 | 52,399 → 52,318 | 952,429 / 678,447 |

The last three Sonnet variants reused the first dream from Sonnet run 1.
The variant that revisited earlier dreams excludes a failed first attempt.
Usage may be slightly undercounted for Opus and the first DeepSeek max run.

Sonnet and Opus finished below their controls. DeepSeek at max and high was close
to break-even. At low effort the share of answers that were right fell from 93.1%
to 88.4% and 90.5%. Earlier Astra replays and partial Grok runs lacked a paired
originals reading. They can't establish a gain over originals.

## Finding evidence for an incident

The [.NET incident test](https://github.com/JiarongGu/Lyntai.Net/blob/master/docs/memory-measurements.md#dreaming-over-past-incidents-2026-12-17)
held out 48 symptoms. A scripted SQLite walk had three steps to reach the original
cause or fix. It started with five entries and could hold ten. There was no model
reader or reader token bill. A summary alone scored zero. All rows share the
same originals control. Token counts cover generation and any checks.

| Generator and recipe | Original evidence / 48 before → after | Dream tokens in / out |
| --- | ---: | ---: |
| Qwen2.5-7B-Instruct Q4_K_M, quotations | 39 → 39 | 23,796 / 3,786 |
| Same Qwen, numbered passages | 39 → 36 | 23,935 / 3,844 |
| gpt-6.3-astra, initial prompt | 39 → 30 | 120,574 / 4,596 |
| Same Astra, revised prompt and projection | 39 → 35 | 120,714 / 2,726 |
| Same Astra high, summaries and links | 39 → 32 | 120,520 / 7,884 |
| Same Astra high, separate budgets | 39 → 39 | 236,060 / 7,266 |
| Same Astra high, substitution | 39 → 39 | 237,242 / 8,107 |

## Other evidence about indexing

[LongMemEval, Table 3](https://arxiv.org/pdf/2410.10813#page=9) tested round retrieval
on LongMemEval-M, a 500-question benchmark. Llama 3.1 8B Instruct extracted user
facts. Stella V5 1.5B retrieved the original rounds. Recall@10 was **69.2%** with
rounds as search keys, **78.4%** with rounds plus facts and **65.4%** with facts
alone. These are retrieval scores without a reader. The table gives no per-condition
token bill. This independent study used a different index and data from either Lyntai.

## Feelings

A separate [September 2026 .NET experiment](https://github.com/JiarongGu/Lyntai.Net/blob/master/docs/memory-measurements.md)
used Gemma 3 4B Instruct Q4_K_M and the NRC-VAD lexicon to rate 5,882 LoCoMo
turns. Of these, 1,424 were cited by 1,540 questions. Within length groups,
emotional intensity predicted later use at about chance (model AUC 0.474).
There was no dream generator or answer reader. Rating token totals weren't reported.
