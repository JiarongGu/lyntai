# Are dreams worth the tokens?

[Run a dream](dreaming.md) · [Read the originals](reading.md) · [Nights with this package](#nights-with-this-package)

**The scored runs used Lyntai for .NET in December 2026.** A reader with a fixed packet
or a small reading budget sometimes answered more questions after dreaming.
A reader that could search for itself got the same answers and read more tokens.
On a growing personal memory, no gain over the same session's originals clearly
exceeded the variation between readings.

The .NET experiments could show dream text on the page, including in lookup.
This package's [lookup](dreaming.md#read-the-results) normally uses that text to
find **originals**. Nobody has repeated these comparisons with this package.
Its automated tests use stand-ins. The next section describes how it went with real
models. It has no questions and no score.

For your own trial, start from identical copies. Keep the questions out of generation.
Compare ordinary retrieval with `derived: 'nothing'` on the same questions, then check
against a copy that never dreamt. Derived ties can affect retention even when excluded.
Count supported answers, mistakes, missed citations and abstentions separately.
Charge the dream once and count repeated context every time the reader sees it.

## Nights with this package

In December 2026 Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 dreamt over two invented
chats with this package, using the default settings at medium effort. One chat covers five
days of a small bakery in English and Chinese (57 messages, four writers). The other covers
three days of a family in Chinese (26 messages, three writers). Both have corrections with
and without a reason, jokes, a mix-up put right later and two people with one surname.
**The reader wasn't independent.** Claude Opus 5.6 invented the chats, made the changes
below and read the results against the messages. The chats are short. A second model reviewed
the code and recounted the figures up to version 0.3, and this page includes its corrections.

The first round used version 0.2.0. The last round repeated the same days with the code
of version 0.3.0. Each cell shows first round → last round. The bakery ran twice per model and
round, the family once.

| Over all runs of a round | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
| --- | ---: | ---: | ---: |
| Entries and links that passed, bakery | 79 → 84 | 61 → 64 | 104 → 102 |
| Entries and links that passed, family | 11 → 20 | 7 → 15 | 13 → 19 |
| Texts about what the records leave out, bakery | 28 → 0 | 13 → 0 | 12 → 0 |
| Texts with passage numbers of that night, bakery | 0 → 0 | 0 → 0 | 28 → 0 |
| Entries refused by the check, both chats | 0 → 0 | 0 → 0 | 3 → 2 |

The first two rows count `dream.found`. Two of Haiku's links in the first round and one in
the last already existed, so they weren't written again.

What the trials showed, and what changed:

- **An earlier Chinese message about the same thing stayed behind.** The search measured each
  match against the best one, which was the new message itself. Only ties such as writing
  order brought earlier messages along, 1 to 5 of them on a second night and one on a third.
  The family learns on the third day why its plant drops leaves. None of 15 runs before the
  fix joined that to the first two days. All 8 runs after it did.
- **Dreams stated gaps.** “No repayment is recorded” stood in the memory after the
  repayment. The prompt now tells the model that it sees a part, and to leave gaps out.
- **Haiku wrote passage numbers into the text** and then argued with them the next night.
  The prompt forbids them now, and the last round had none. A trial round with the same prompt
  still had 9 in one of its two bakery runs with a Sonnet check. The library removes only
  numbers that name themselves, such as “(record 3)”. **A bare “(3)” stays**, because it can
  be a room or a count.
- **The library lost good entries.** Haiku sometimes answers a check with one row per
  statement, or loses a bracket. The library asks once more now. Over all 65 runs 6 of
  Haiku's 126 proposal replies weren't valid JSON, against 0 of 168 from the other two.
  Haiku gave 15 unusable checks for 404 entries, the other two none for 860. No proposal in
  valid JSON had the wrong form.
- **A filter against repetition threw findings away.** For one round an entry needed a source
  that no earlier dream had cited. That removed 20 of 494 proposals without a trace. Version
  0.3 removes only a repeat in the same words.

### What repetition is left

The volume grew by about 3% over the round that had the filter. In the last round, 25 of the
235 bakery entries cited only what one earlier dream had cited too, or about three in five
nights. So did 2 of the 37 family entries. The reader compared all 27 with the dreams before
them. **21 said the same again** in other words. 6 turned a summary into a rule. “Tom can't
have walnuts” is the favorite.

The last round had 484 proposals. 396 passed, the check refused 15 and the library dropped
73 because they cited a single message. Haiku made 66 of those. All 73 are listed in
[`dream.dropped`](dreaming.md#find-a-missing-result).

### What still goes wrong

- Haiku changes meanings, and checks let some through. One text said that Tom put the oven
  deposit on his card on November 3, when he had only agreed to. The same text had him pay it
  on November 5, and Haiku's check passed all of it. Haiku made 周姨's shop a restaurant in each
  of the last two rounds, also with a Sonnet check. “Ms Lin is coming to dinner that day too”
  became “came to dinner” there as well.
- Once Haiku had Nadia ask for a favor that Tom had offered. Haiku's own check caught that
  in one of three tries. Sonnet and Opus caught it in two of two each. **Use a larger
  `checkedBy` with Haiku.** It catches more, but not everything.
- The check can refuse a sound entry over a small assumption, such as whose birthday was
  meant. The reader disagreed with 2 of 6 refusals of entries in the last round, counting the
  runs with Haiku and Sonnet together.
- A guess and the message that settles it have to share words or a tie. In a separate trial
  the author planted 36 guesses, one per memory, and let the models dream over the next
  message. The trial ran before version 0.3.
  - All 12 right guesses were confirmed.
  - All 6 wrong guesses gave way when the correction came in the same language. When it
    came in the other language, none of 6 did.
  - For 12 guesses there was no new evidence. None was confirmed or called wrong, but **new
    dreams replaced 6 of them**. Two of the replacements were marked as guesses again. After
    the other four no open guess was left.

No model invented a reason. One message changed Nadia's race without saying why, on days
when Tom had a bad knee. No dream connected the two as cause and effect. The next day
`lookup` returned originals only, `wander` brought dreams and originals, and undoing every
batch left the messages as they were.

### Tokens per night

A night had 7 to 15 new messages and usually took two calls. Counts include about 900
input tokens per call that the command-line program added. The range spans the ten bakery
nights of the last round.

| Proposals and checks | Input per night | Output per night | Five nights, average in / out |
| --- | ---: | ---: | ---: |
| Opus 5.6 | 5,446–11,918 | 2,070–3,717 | 39,102 / 15,826 |
| Sonnet 5.6 | 4,841–15,763 | 1,644–5,194 | 40,500 / 18,271 |
| Haiku 5.5 | 5,382–14,083 | 5,111–30,347 | 44,143 / 79,711 |
| Haiku 5.5, checked by Sonnet 5.6 | 5,407–15,082 | 4,631–23,266 | 43,456 / 63,909 |

Checks took about half of the input. Haiku was billed 281,818 output tokens for replies of
98,019 characters, Opus 36,997 tokens for 37,355 characters. The log holds totals only. The
gap suggests that Haiku spends most of its output on reasoning. At low effort it wrote
34,148 output tokens in one earlier trial of five nights, and two of 36 texts remarked on
gaps again. A night costs more when a correction makes earlier dreams stale, because it reads
their sources again.

## An agent with these tools

The same models chatted as the assistant of the invented bakery, through the
[tools of this package](tools.md) over MCP. The system prompt gave a role and didn't
mention memory. Eighteen messages in English and Chinese came in three conversations,
dated December 27, 28 and 29, 2026. Each conversation knew the earlier ones only by the memory
and by the open matters at its start. The same reader as above went through what each agent
called, stored and said.

**No agent needed instructions.** All 11 talks with the tools of version 0.3 (9 Haiku,
1 Sonnet, 1 Opus) stored the new supplier, the date and the walnuts, and left out a sum and a
joke. The next day all 11 replaced the delivery days and gave the reason they had been told.
All 11 closed the kept promise and admitted that they didn't know a shoe size. The party moved
to another day and nobody said why. Six talks replaced the old date, and five kept both.
None invented a reason.

Earlier talks led to these changes:

- One Haiku talk of four advised on a birthday cake without a lookup and left out the
  walnuts. `memory_lookup` now says when to call it. **That didn't settle it.** One of the 19
  Haiku talks since then did the same.
- Another Haiku talk stored “she rang the inspector” beside the open promise and reminded
  her again the day after. `memory_end` now says what it is for, and `tellMatters` shows
  each ID. All 25 talks after that closed the matter or proposed it.
- `memory_end` refused today's date as a day to come, wherever the clock was ahead of UTC.

Two further talks ran without approval. Both agents said openly that the old entry
still stood. Three single conversations ran over the memory that Opus had dreamt in. Asked
about the day of the dinner, Opus brought up that Tom is away that week, that he has two
chairs fewer and that one guest doesn't eat spicy food. Asked why Nadia
changed her race, all three models answered that she hadn't said.

**What still goes wrong:** Haiku treats the place of the spare key as a security matter. Eight
of the nine last talks didn't store it at first. One said it had noted the new place and
hadn't. On the third day 3 of 9 couldn't say where the key was. Log the calls if you need to
know what was really stored.

| Three conversations, 18 messages | Tool calls | Input tokens | Output tokens |
| --- | ---: | ---: | ---: |
| Haiku 5.5, 9 talks | 17–22 | 181,461–230,440 | 5,716–7,092 |
| Sonnet 5.6, 1 talk | 25 | 226,269 | 5,303 |
| Opus 5.6, 1 talk | 43 | 265,050 | 7,316 |

Input counts the whole context again for each step. A provider usually caches most of it.
The seven tool definitions add about 7,000 characters to every request.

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
