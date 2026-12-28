# Memory measurements

The first three sections come from Lyntai for .NET's `docs/memory-measurements.md`. They describe the measured .NET implementation and its prompts. The Node tests use fixed replies to check parsing and behavior. They give no estimate of answer quality or model cost. The historical comparison graded notes as `associative`. To reproduce that choice supply `policy: { grade: () => 'associative' }`. A private fixed prompt prefix from that run is unavailable. The current v7 implementation follows the current .NET handling of unread sources. The historical run recorded them differently in five of 40 comparisons. The reported 96.4% used the raw ranking. The current dream `lookup` shows originals and can produce a different page.

## Second and seventh recipes

The independent-reader experiment used 2,182 passages, 60 questions and three readings. The measures below give the share of correct answers and correct answers per 1,000 tokens. Each generation used windows of 200 rows, up to 4,096 output tokens, 240,000 prompt bytes and 80 calls. The two readings are lookup and wander.

| Generation | Lookup | Wander | Model work |
| --- | --- | --- | --- |
| Originals | 93.7%, 1.96 | 88.2%, 1.36 | No generation |
| v2 | 96.4%, 2.13 | 88.1%, 1.68 | One generation, 11 calls. Codex model, effort and token counts unrecorded. |
| v2 with an extra check | 92.6%, 1.99 | 84.8%, 1.54 | 11 check calls, 238,213 input tokens including 125,440 cached, 13,820 output |
| v7 | 91.4–94.9%, 1.96–2.01 | 88.0–92.7%, 1.48–1.63 | Three generations, 22 calls each |

The extra check and v7 used `gpt-6.3-astra` at high effort. The three v7 generations consumed 635,865, 627,563 and 639,186 input tokens including 216,320, 237,056 and 246,272 cached. Output counts were 29,835, 29,663 and 28,183. The extra check lowered all four v2 measures. The spread across v7 generations was as large as the differences between recipes. A single v2 generation cannot establish a consistent gain.

## Incremental work

The .NET replay at `a22eef10` started with 1,091 passages and added 218, 218, 218, 218 and 219 in sequence. It used `gpt-6.3-astra` at high effort and a Claude Sonnet 5.5 reader. With the soft check and only `increment`, the six dreams used 117 calls, 2,592,447 input tokens and 107,263 output tokens. Adding `compactRows`, `linkedRows`, `linkUse` and `nearestOnly` reduced this to 65 calls, 981,105 input and 70,484 output. That is about 38% of the input. This experiment predates later wording changes.

## Retrieval

On 1,536 paired questions across ten LoCoMo conversations, the .NET retrieval experiment measured an evidence hit rate of 64.3% for the default graph, 64.5% for vector search and 70.3% with semantic seeding. It used `all-MiniLM-L6-v2` in process. No generation tokens were required. Hub correction changed the semantic result to 70.6%, losing nine hits and gaining thirteen. The reported paired test gave p = 0.523. The result supplied no reason to enable it by default.

## Search and dream graph speed

Measured in December 2026 on Node.js 26.13.1 with SQLite 3.54.1, comparing `7d7de71` with the version after it. The memory held 36,000 invented sentences of mostly Chinese, about a year of conversation. No model took part. A search goes through the texts one by one when no word of three or more characters is in the index.

| Milliseconds | Before | After |
| --- | ---: | ---: |
| `seed` in SQLite, 4 questions of 8 to 17 characters and one word of 2, median | 1,682 | 188 |
| Whole `recall` of the graph engine, 6 such questions, median | 2,395 | 372 |
| Whole `recall`, one question of 38 characters | 15,272 | 442 |
| Building a dream graph in memory from 36,000 originals and 1,800 changes | 14,700–19,800 | 630–710 |

Each search folded every text again for each word and again to order the matches. It now folds a text once and counts all the words in it. Each entry of a graph in memory looked through all others for the one written before it. It now starts at the number below its own.

Both versions answered 105,600 searches over random texts of letters that fold unusually, with NULs and halves of surrogate pairs among them. They also answered 154 whole recalls and built four dream graphs. Every ID, order, score and stored state was the same.

Leaving out the longer words, which the index had just missed, would have saved at most about another fifth. The index folds some rare letters differently, such as U+1C80 and `в`, so that could lose a match. A bulk import into the dream graph was not needed. Building a dream graph into a SQLite file still commits every entry by itself, which took 28 to 38 seconds for 6,000 originals. The default keeps it in memory.

## Nights with the earlier Node implementation

Commit `1ef85b2` recorded these December 2026 trials in “Nights with this package”. They used an earlier Node implementation at medium effort. Each cell compares version 0.2.0 with 0.3.0. Each model ran the bilingual bakery chat twice per round (57 messages, four writers, five days) and the Chinese family chat once (26 messages, three writers, three days). Claude Opus 5.6 wrote the chats, changed the implementation and judged the output. The reader was not independent.

| Total per round | Claude Opus 5.6 | Claude Sonnet 5.6 | Claude Haiku 5.5 |
| --- | ---: | ---: | ---: |
| Entries and links that passed, bakery | 79 → 84 | 61 → 64 | 104 → 102 |
| Entries and links that passed, family | 11 → 20 | 7 → 15 | 13 → 19 |
| Texts stating gaps, bakery | 28 → 0 | 13 → 0 | 12 → 0 |
| Texts containing passage numbers, bakery | 0 → 0 | 0 → 0 | 28 → 0 |
| Entries refused by checks, both chats | 0 → 0 | 0 → 0 | 3 → 2 |

Across 65 runs, Haiku returned invalid JSON for 6 of 126 proposals and unusable checks for 15 of 404 entries. The other models combined had 0 of 168 and 0 of 860 respectively. Input includes about 900 extra tokens per call from the command-line client. The ranges below cover the ten bakery nights per pairing in the last round.

| Proposal and check models | Input tokens per night | Output tokens per night |
| --- | ---: | ---: |
| Opus 5.6 | 5,446–11,918 | 2,070–3,717 |
| Sonnet 5.6 | 4,841–15,763 | 1,644–5,194 |
| Haiku 5.5 | 5,382–14,083 | 5,111–30,347 |
| Haiku 5.5 with Sonnet 5.6 checking | 5,407–15,082 | 4,631–23,266 |

Several things changed together, including retrieval and duplicate handling. The counts cannot isolate the effect of the wording or retry. One intervening run with the same wording still had nine texts with passage numbers. At low effort Haiku stated gaps in two of 36 texts. A plan to pay became a completed payment and passed review. These trials give no answer accuracy score for the current package.

## Nights with the opt-in options

On December 29, 2026, Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 ran the code of commit `7d7de71`. The Claude Code 2.1.355 command line answered at medium effort, and each model checked its own proposals. The schema was in the system message. The client added roughly 600 input tokens of its own per call and ignored `temperature` and `maxTokens`. All other settings were the defaults.

There were two invented chats in English and Chinese. The theatre chat in `scripts/night.ts` has 12 messages and one night. The book fair in `scripts/nights.ts` has 36 messages over three days, with one applied dream per day. Later days settle what earlier ones left open. Claude Opus 5.6 wrote the fair and compared all 1,014 accepted entries with the messages. The entries were listed by the messages they cite, without model or setting. Numbers and headings can still give the setting away, and the reader had seen the first 12 theatre nights with their labels. **The reader was not independent and the chats are short.**

### The standalone wording

Each cell shows `'current'` → `'standalone'`. Runs with and without `retryInvalid` are pooled, since a retry leaves the first request unchanged. Both sides had the same number of runs.

| Theatre, one night | Haiku 5.5 | Sonnet 5.6 | Opus 5.6 |
| --- | ---: | ---: | ---: |
| Nights per side | 20 | 10 | 10 |
| Texts accepted | 80 → 76 | 24 → 30 | 19 → 30 |
| Links accepted | 51 → 52 | 25 → 21 | 41 → 38 |
| Entries stating a gap | 47 → 7 | 12 → 0 | 18 → 0 |
| Entries with passage numbers | 58 → 5 | 0 → 0 | 0 → 0 |
| Entries that contradict the chat | 0 → 6 | 0 → 0 | 0 → 0 |
| Texts marked as intuitions | 24 → 7 | 5 → 27 | 13 → 25 |

| Book fair, three nights | Haiku 5.5 | Sonnet 5.6 | Opus 5.6 |
| --- | ---: | ---: | ---: |
| Runs per side | 2 | 4 | 4 |
| Texts accepted | 33 → 44 | 63 → 61 | 42 → 57 |
| Links accepted | 24 → 27 | 32 → 31 | 60 → 53 |
| Entries stating a gap | 15 → 3 | 32 → 0 | 42 → 0 |
| Gaps another message fills | 6 → 0 | 21 → 0 | 25 → 0 |
| Entries with passage numbers | 15 → 0 | 0 → 0 | 0 → 0 |
| Entries that contradict the chat | 3 → 5 | 0 → 0 | 0 → 0 |
| Texts marked as intuitions | 12 → 0 | 35 → 58 | 28 → 54 |

- **The wording did what it asks.** Without it, a text could say that no repayment was recorded while another message reported the repayment.
- **Haiku made more mistakes with it**, 11 in 199 entries against 3 in 188. The sample cannot rule out chance. The wording makes Haiku write Chinese for Chinese records, where it otherwise wrote English. Three mistakes turned “I only have the van that afternoon” into having nothing but the van. Others merged two blue cases or told a planned snack as ordered. Haiku's check accepted all 14.
- **Dates turn texts into intuitions.** With the wording Sonnet and Opus usually write when something was said. A check sees the text of the messages without their dates, so it cannot support that. Of 172 dated texts by these two models 164 were marked, and none of 6 undated ones. In four extra theatre nights with the date at the start of each message, none of 14 texts was marked. See [a trial check that sees dates](#a-trial-check-that-sees-dates).
- **Outcomes can miss the text they belong to.** On the third night of the fair, a text by Sonnet or Opus told that the torn tent was mended in 8 of 8 runs without the wording and in 2 of 8 with it. An earlier dream had filled the default window of 12 rows, and the news came in the next window. With `windowSize: 60` a text told it in all 8 further runs, four per side. They averaged 18,576 input tokens and 6 calls per run instead of 29,184 and 13. Their entries were counted and not compared with the chat.

### Token use

The wording adds 134 input tokens per proposal. Averages per run at list prices, input / output:

| Run | `'current'` | `'standalone'` |
| --- | ---: | ---: |
| Theatre, Haiku 5.5 | 5,862 / 10,697, $0.006 | 5,416 / 8,761, $0.005 |
| Theatre, Sonnet 5.6 | 4,716 / 2,870, $0.038 | 4,772 / 3,140, $0.040 |
| Theatre, Opus 5.6 | 4,894 / 2,344, $0.067 | 5,182 / 2,603, $0.073 |
| Fair, Haiku 5.5 | 32,621 / 49,935, $0.029 | 33,474 / 47,550, $0.028 |
| Fair, Sonnet 5.6 | 27,674 / 14,173, $0.199 | 28,866 / 13,890, $0.196 |
| Fair, Opus 5.6 | 30,819 / 10,572, $0.339 | 29,375 / 10,780, $0.336 |

Output includes reasoning. Haiku exceeded the default `maxTokens` of 1,536 in 133 of 140 calls, with up to 8,947 tokens. Sonnet did in 41 of 142 calls and Opus in 14 of 145. With the client's own limit set to 1,536, all four Haiku nights failed at the first proposal. A failed call gets no retry.

### The second attempt

Of the first attempts at a proposal, 1 of 66 by Haiku was unreadable and 0 of 139 by the others. With `retryInvalid`, 9 of 32 checks by Haiku had an unusable row and none of 75 by the others. Without it, one Sonnet check in 36 came back as prose. That lost two texts and left nine messages for the next night.

- Of the 9 second attempts 8 were usable. Five of them saved 11 texts.
- **The other four were about links only and saved nothing**, because a link stays without a verdict. One of these failed twice. It left nine messages unread that would have counted as read without the option.
- **Changed since:** an unusable verdict on links alone no longer causes a second attempt. The recorded replies of the 40 theatre nights with the option gave the same entries with 84 calls instead of 86.
- An attempt cost about 2,770 input and 2,520 output tokens on average, roughly half a theatre night for Haiku in input and a quarter in output.
- The two unreadable replies from runs without the option were replayed with it, three times each. All six second attempts were usable.
- Haiku often gives one support array per sentence. The library separates sentences only at a space or line break, so a Chinese text without spaces counts as one. One theatre night without the option lost four of its five texts this way.

### An edit under selective invalidation

Five trials stored the fair in a SQLite graph, dreamt once with 60 rows and replaced one message, “the bakery now delivers at nine”, with a correction. Sonnet and Opus ran twice and Haiku once. With `selectiveInvalidation` 9 to 20 dreams stayed instead of none. In all five, a text went on saying nine o'clock, without the citation. The next dream didn't change it. In the three trials that logged the request, it wasn't shown to the model. `lookup` returned the corrected message, while `wander` put the old text above it.

**Changed since:** `selectiveInvalidation` now puts away every dream that cites a changed message and reads the other messages it cited again. Five new trials used the same models, chat and edit.

- The dreams put away were exactly those that cited the message, 1 or 2 of 9 to 12. No text said that the bakery would deliver at nine any more.
- Between 6 and 13 messages became unread. The next dream was shown all of them. Texts and links then cited each one again, apart from one message in two of the trials.
- In all five a new text gave the corrected time of eleven.
- That dream took 2 or 3 calls and 5,774 to 13,116 input tokens. It was also shown neighbors that had been read, 22 to 36 messages in all, and told the unchanged matter of the posters a second time in every trial.

### A trial check that sees dates

**These figures come from a changed copy. The package doesn't work this way.** Proposals are made from rows with dates, while a check gets the text of the sources alone, as in the .NET code. In the copy `cited` in `src/dreaming/checks.ts` returned `{ date, text }`, with the day as the proposer sees it. The instructions of the check and everything else stayed the same.

The present levels `'soft'` and `'hard'` follow the .NET library and see no dates. For an exact date read the originals, which `lookup` returns.

First, the texts accepted in the nights above, with either wording. Each cell shows how many were marked as intuitions. Links are never marked.

| Usual check | Haiku 5.5 | Sonnet 5.6 | Opus 5.6 |
| --- | ---: | ---: | ---: |
| Texts without a date | 10 of 143 | 0 of 11 | 1 of 12 |
| Texts with a date | 33 of 90 | 125 of 167 | 119 of 136 |

The proposals of the `'standalone'` runs were then judged again without proposing anew, once by the usual check and twice by the copy. Each model judged its own texts. In a further round the copy judged them with one correct date in each moved back by a day.

| Dated texts from `'standalone'` | Haiku 5.5 | Sonnet 5.6 | Opus 5.6 |
| --- | ---: | ---: | ---: |
| Marked by the usual check | 11 of 43 | 82 of 90 | 79 of 82 |
| Marked by the copy, two rounds | 0 of 86 | 11 of 180 | 10 of 164 |
| Refused or marked by the copy with a moved date | 31 of 43 | 87 of 87 | 80 of 80 |

Every text that the copy still marked for Sonnet and Opus had a guess in it or a detail its sources didn't mention. There was no usable verdict on 7 of the 86 texts by Haiku and 1 of the 180 by Sonnet.

Last, 31 claims with a known answer were judged three times by each check. They were written for this test over ten invented messages. Cells count passed / marked / refused, and for Haiku also those without a usable verdict.

| Claims | Sonnet and Opus, usual | Sonnet and Opus, copy | Haiku, usual | Haiku, copy |
| --- | ---: | ---: | ---: | ---: |
| Right date of a message | 0 / 30 / 0 | 30 / 0 / 0 | 0 / 14 / 0 / 1 | 13 / 0 / 0 / 2 |
| Wrong date of a message | 0 / 35 / 1 | 0 / 0 / 36 | 1 / 11 / 3 / 3 | 0 / 0 / 18 / 0 |
| Right date worked out from “next Wednesday” | 0 / 25 / 5 | 30 / 0 / 0 | 1 / 11 / 0 / 3 | 15 / 0 / 0 / 0 |
| Wrong date worked out | 0 / 25 / 11 | 0 / 0 / 36 | 0 / 15 / 0 / 3 | 2 / 1 / 14 / 1 |
| Guess at a cause or outcome | 6 / 24 / 0 | 6 / 24 / 0 | 6 / 8 / 0 / 1 | 5 / 6 / 0 / 4 |
| Faithful, without a date | 24 / 0 / 0 | 24 / 0 / 0 | 12 / 0 / 0 / 0 | 12 / 0 / 0 / 0 |

What dates changed in the trial:

- With the usual check the mark says little about a dated text, because right and wrong dates get it alike. It also refused five right dates.
- With dates the mark was left for guesses. A date that follows from the day of a message no longer counted as one.
- **A wrong date then cost the whole text.** The usual check mostly keeps it with a mark. The copy refused it along with anything else it said.
- Haiku still let 12 of 43 moved dates pass.
- A check took about 160 to 280 more input tokens. Output did not rise.
- The .NET library was read for this and not run.

The copy judged existing texts only. No full night ran with it. `check: 'hard'`, folds and the later review of intuitions, which gets no dates either, were not tried. The same reader as above wrote the claims and judged the results.

## Divided nights

On December 29 and 30, 2026, the four kinds of work of a dream were given to different models with [`jobs`](dreaming.md#divide-the-work). This ran on the code that added `jobs`, `throughDreams` and `characterRuns`. Claude Sonnet 5.6 or Opus 5.6 connected. Claude Haiku 5.5 checked at medium effort and shortened at low effort. The command line, its extra tokens and the ignored limits were as in the nights above. All runs used `preset: 'incremental'` with the default wording. The divided ones set `retryInvalid: true` and `review: false`.

The material was the book fair of `scripts/nights.ts`, 36 messages in three nights, and the first conversation of LoCoMo (Maharana and others, 2024), 419 short messages in seven nights. For long originals the same conversation was used with every eight messages joined into one, which gives 61 originals of about 1,000 characters.

Opus judged the accepted texts and links of the LoCoMo and fair nights by their dated originals, without being told which way they came from. The author, another Claude Opus 5.6, read what it refused and all the fair's texts. **These are the same family of models, the samples are small, and neither reader was independent.** The way back counts LoCoMo's own questions, 150 of them, where one page of six entries by `wander` shows the evidence or a dream that cites it. It ran without an embedder. With the originals alone it was 5% for the short messages.

### The whole of it, over long originals

| Seven nights, 61 long originals | One model for everything, 2 runs | Divided, `lean`, shortened, 1 run |
| --- | ---: | ---: |
| Calls to the connecting model | 20, 24 | 7 |
| Its input tokens | 248,968, 265,793 | 32,657 |
| Its output tokens | 37,109, 39,870 | 13,798 |
| Calls to the other model | 0, 0 | 15 |
| Its input / output tokens | 0, 0 | 95,684 / 42,219 |
| Texts and links accepted | 55, 45 | 35 |
| Refused by the judge | 0, 2 | 1 |
| Way back | 66%, 67% | 59% |
| Originals cited | 44, 46 | 52 |
| Pairs of originals from different nights brought together | 182, 218 | 119 |

The connecting model read 87% less and wrote 64% less. What got worse is reach. The dreams joined about 40% fewer pairs from different nights and led back to the evidence somewhat less often.

### Over short messages

| Seven nights, 419 short messages | One model, 2 runs | Divided alone, 1 run | Divided, `lean`, 2 runs |
| --- | ---: | ---: | ---: |
| Input of the connecting model | 185,960, 204,167 | 132,086 | 133,831, 116,632 |
| Its output | 45,148, 48,560 | 27,106 | 25,043, 23,478 |
| Texts and links accepted | 80, 77 | 79 | 67, 58 |
| Refused by the judge | 0, 0 | 2 | 1, 3 |
| Way back | 53%, 46% | 47% | 51%, 53% |
| Pairs from different nights | 427, 401 | 528 | 268, 275 |

Here all of the saving comes from moving the check and leaving out the review. `lean` read as much as `incremental` and joined a third fewer pairs. The six refused texts of the divided runs say that two mentions may be one event, or list a date that looks odd. The author found none that turns a statement around or gives it to somebody else. A stricter check would have refused some of them.

| Book fair, three nights | One model, 2 runs | Divided alone, 1 run | Divided, `characterRuns`, 1 run | Divided, `lean`, 2 runs | The same, Opus connects, 1 run |
| --- | ---: | ---: | ---: | ---: | ---: |
| Input of the connecting model | 17,685, 16,951 | 8,883 | 9,924 | 9,758, 9,697 | 9,766 |
| Its output | 11,354, 9,891 | 6,188 | 6,113 | 6,220, 6,593 | 6,003 |
| Texts standing at the end | 17, 16 | 17 | 11 | 5, 7 | 7 |
| Of these out of date | 8, 8 | 8 | 3 | 0, 0 | 0 |
| Links | 8, 6 | 8 | 7 | 6, 6 | 12 |

**This is where `lean` helps most.** With whole clauses as words, earlier Chinese dreams never came back, so nothing revised them. After three nights one text said that no repair of the table was recorded and another that it was repaired. With `lean` the connecting model saw its earlier texts and revised them.

### Who can do what

- **Checking needs less.** Haiku judged 197 texts that Sonnet and Opus had proposed on other nights, with a soft check. A reader had found 193 of them right. Haiku refused one of the 193 and marked 7 as intuitions. The models that proposed them had refused none and marked 93, mostly for dates, which a check doesn't see. Of the four wrong ones Haiku let three pass and marked one. The larger models marked three and refused one. Of 39 invented wrong claims, each judged three times, the soft check refused 53 of 117 with Haiku, 54 with Sonnet and 55 with Opus.
- **It misses the form more often.** Over all runs, trials and second attempts included, Haiku was asked for 775 verdicts and gave 701 in the right form. A second attempt named only the first claim without a verdict, and Haiku then answered that one alone. It names all of them now.
- **The separate review can go.** Twenty-four invented guesses were held against the messages of the next day, which prove 13 wrong and 4 right and leave 7 open. Without a review the connecting model revised 26 of 26 wrong ones, in two rounds, and none of the other 22. A review by Sonnet corrected 24 of 26, and one by Haiku 36 of 39 in three rounds with four corrections that weren't due. What is lost are confirmations. Sonnet's review confirmed 8 of 8.
- **Connecting needs the most.** Haiku connected the fair once with `lean`. Texts spoke of “dream 17” and “row 4”, one contained “Mora? No: Mira said”, the judge refused 2 of 22, and 3 of 8 standing texts were out of date.
- **Copying beats retelling.** Haiku first retold each long original in a line. The judge then refused 15 of 100 dreams in three runs. In one, seven years of art had become seven years of pottery, and later dreams built on it. When Haiku copied passages instead, and code dropped the 2 of 107 that weren't in the original, it refused 3 of 103 in three runs. Either way the connecting model read 25,000 to 33,000 tokens. One of the runs with retold lines used an earlier form of `throughDreams`. Retelling had led back more often, 67% to 76% against 58% to 63%.

### What code alone could not do

- **Skip the check where all words are in the sources.** Wrong claims reuse the words of their sources. The usual share of words found there was 93% for a wrong speaker and 85% for a mix-up of two things, against 64% for right claims. At a threshold of 90% it would have waved through 14 of 50 wrong claims and only 50 of 193 right ones.
- **Merge texts that are nearly the same, or leave out very short ones.** Among 2,092 LoCoMo messages one pair shared nine tenths of its words. Very short messages were at most 0.3% of the bytes. A small difference is also often the news, such as another number.
- **Shorten by cutting.** Of 59 questions whose answer stands in a long original, the first 320 characters kept the answer's words for 17 and the best matching passage for 16. A line of about 200 characters by Haiku kept 31, and copied passages of about the same length 30.
- **Bring back earlier dreams without their originals and nothing else.** The room went to other read messages, and the input stayed the same. Leaving out all read originals that a dream tells of read 31% less than `incremental` over the short messages, but no link reached across nights. So `throughDreams` shows the nearest one itself.

Code did better at choosing what to read. For 35 new Chinese messages of a kitchen chat, 32 shared no whole clause with any earlier message, so the three nearest were chosen by place alone. They held 32% of the messages that dreams joined them with, and 47% with `characterRuns`. English is compared as before. Over 10,000 invented sentences choosing the neighbors of 60 new ones took 0.8 seconds instead of 0.2.

## Compare one night

From the source checkout run `node scripts/night.ts` with `NIGHT_URL` set to a full Chat Completions endpoint, `NIGHT_MODEL` to the model ID and optionally `NIGHT_KEY` to its bearer token. Alternatively pass a local module path as the first argument. It must export an `ask` function of type `DreamAsk`. The built-in client sends the schema in the system message. Use the same adapter and model on both sides.

The script dreams over 12 invented theatre messages in English and Chinese in two fresh journals. It runs the default wording without retries, then `standalone` with `retryInvalid`. Both collect rejection details. Set `NIGHT_MATRIX=1` for two more runs with each option alone. Each run allows up to eight calls of 1,536 output tokens each. Repeat for a small model and record the model, effort, run count, token usage and mistakes.

The JSON output includes replies, accepted changes, links, rejected rows, deferred work, attempts by phase and token totals when reported. Missing totals are `null`. A readable retry counts as recovered even if the check refuses the claim. Compare the flagged gaps and passage numbers with the actual texts and messages by hand. The patterns can miss paraphrases or count real hall numbers. The one for passage numbers also counts dates in brackets such as `(2026-07-09)`. Look for swapped speakers and plans stated as facts too. Treat model output and any saved report as untrusted.

For three nights in a row run `node scripts/nights.ts` with the path of such a module and, if wanted, the dream options as JSON. It prints the changes, rejections and calls of each night and the entries that stand at the end.

## Default behavior with the options off

The comparison against the .NET library used the same inputs as the Node baseline at `718fae0`. The 14 groups of engine and tool checks contained 9,077 cases and 206,058 operations. All Node results matched that baseline. The comparison with .NET still reported 4,456 differences, including 3,800 inspection results, and another 13,516 differences in JSON presentation or messages. These are counts on deliberately varied test cases, including refusals.

The dream replay compared 2,170 steps and 1,298 prompts in 80 scenarios with fixed answers. All steps matched under the reference comparison, which counts differences in error names separately. All 335 raw recall comparisons matched. On pages with dreams, 100 results involving `lookup` still differed as described in [migration](migration.md#differences-from-lyntai-for-net). The Node replay, including reads, matched the baseline after normalizing generated IDs. All 240 sample runs for matters, feelings and companions passed the separate comparison.

## Earlier port comparisons

The port checks used the compiled .NET library and the TypeScript sources. The original test methods were invoked directly from the .NET test assembly. The nine sample suites passed all 235 expanded cases from 182 methods. The four shared contracts passed all 271 checks against their in-memory stores.

A separate core run passed 1,717 cases, including a source check rerun after supplying the two reference source files and the solution marker. That run selected public classes with parameterless constructors in the main memory test namespace. It covered facts and inline rows, including inherited tests. It excluded the sample suites, live suites, graph store suites, coverage scans, parameter arrays and member data. The full xUnit suite was not run.

Both implementations received the same inputs for these comparisons.

- Five texts and five queries with both lenses gave the same ordered IDs, headlines, relevance and scores. The queries included Chinese and an absent word.
- A content key with an occurrence, mixed-language chunks and four subject inputs agreed. DSR retrievability agreed within `1e-14` at ages 0, 1, 10, 300 and 9,999.
- Forty daily notes, a window of four and three calls gave the same prompts, schemas, changes, citations and skipped counts for 24 valid recipes at all three check levels. A separate four-call run alternated the two ends. Eight raw graph pages agreed across the four readings and two lenses. The public `lookup` substitution is tested separately. The providers returned fixed responses. These checks measure no model quality.
- The .NET SQLite store wrote two entries, a symmetric link and mixed high and low policy bits. Node opened the file read-only, then added a third entry and a directed link. The .NET reader and Node agreed on IDs, texts, policy values, weights and the order of the Chinese search hits. A database from the previous migration was also checked through read-only open and `importDatabase`.
- The 28 shared SQL strings and three generated statements agreed after normalizing line endings.

`test/dreaming/recipe-results.json` records the counts and SHA-256 digests of the reference changes and prompt tuples. The six low-to-high bits of the key select `compactRows`, `linkedRows`, `linkUse`, `increment`, `nearestOnly` and `bothEnds`. Each key ends with the check level. The remaining 40 masks must fail before calling a provider.
