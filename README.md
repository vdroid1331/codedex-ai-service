# CodeDex AI service

Explains why code failed, gives hints and reviews accepted code, with a language model (Fastify, TypeScript, MongoDB, BullMQ). [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

**Tests decide whether code is right. The model only explains.** This service can't write verdicts, and nothing waits for it: without it, everything else works as before.

## Get a key

It uses Gemini's free tier.

1. Make a key at https://aistudio.google.com/apikey, in a project **without billing**. Then Google can't charge anything.
2. Put it into `GEMINI_API_KEY` in `.env`: the one of codedex-infra with Docker Compose, else the one here.
3. Compare the limits of your project at https://aistudio.google.com/rate-limit with these. If they differ, change them in `.env`.

| On December 29, 2026 | A minute | A day | Setting |
|---|---|---|---|
| `gemini-4-hydrogen`, asked first | 5 | 20 | `GEMINI_DAILY_LIMIT=20` |
| `gemini-3.5-flash-lite`, asked when the first can't answer | 15 | 500 | `GEMINI_OVERFLOW_DAILY_LIMIT=500` |

`AI_PER_MINUTE=4` is for both together, a little below the smaller one.

Without a key, the pages have no AI buttons. `AI_MOCK=true` gives made-up answers, to try out the pages.

**Google may use what is sent to improve its models, and people may read it.** That is fine for practice code, but not for code of an employer or anything private. The pages say so next to each button. Read the [terms](https://ai.google.dev/gemini-api/terms) before you let the public in: among other things, users in the EEA, the UK and Switzerland need the paid tier.

## How a question is answered

1. The browser posts a question. The submission service says whether help is allowed, and gives the code and verdict. The problem service gives what everyone can read about the problem.
2. If the same question was asked before, by anyone, the saved answer comes back at once and costs nothing.
3. Otherwise it counts towards the user's limit of the day and goes into `AIQueue`, which asks no more than `AI_PER_MINUTE`.
4. The worker asks the first model. If its limit is used up or it fails, it asks the next one. A model that was too busy is asked last for five minutes.
5. The answer is checked, saved and published to the Redis channel `ai:result`. The socket service forwards it to the user.

If nothing works, the user gets the request back and reads that there is no answer.

- **No help in contests and interviews:** not for problems of a contest that isn't over, also a virtual one of the user, and not for anything during an interview.
- **Hidden tests are never sent**, and neither are names or email addresses. So the model can't give them away.
- **Code is not trusted.** A comment such as "ignore your rules" is only data: each part of the prompt is between markers with a random number. Answers have to fit a schema, can't be long, and hints can't have code blocks. The browser shows them like text of a user.
- Answers are deleted after 180 days, and the prompt as soon as there is an answer.

## Endpoints

Below `/api/v1`. All need an access token with `ai:use`, and show only the user's own. Every role has that permission. To keep AI for yourself, take it out of `user` in the `roles` collection of the auth service.

| Route | What it does |
|---|---|
| `GET /ai/allowance` | How many requests are left today, and which companies see the code |
| `POST /ai/feedback` | Asks. Takes `kind`: `explain` or `review` with a `submissionId`, or `hints` with `problemId`, `language` and `code` |
| `GET /ai/feedback` | The last answer for a `submissionId`, or the last hints for a `problemId` |
| `GET /ai/feedback/:id` | One, with its status |
| `GET /admin/ai` | With `queue:manage`: the models, and what was used |
| `GET /health` | Whether MongoDB and Redis can be reached (without a token) |

Admins turn everything off under **AI feedback** in the settings of the admin panel.

## Evaluation

94 questions with known answers, in `src/evaluation`: the complexity of 39 reference solutions, 26 programs with one mistake each that our judge has refused, hints that must not contain the solution, and code that tries to talk the model into something.

    docker compose exec ai node dist/evaluation/evaluate.js --group bugs --count 20

| Option | What it does |
|---|---|
| `--model <name>` | Asks another configured model than the first |
| `--group <name>` | Only `complexity`, `bugs`, `hints` or `injection` |
| `--count <n>` | Asks at most that many new questions |
| `--report` | Asks nothing, and only shows the score so far |
| `--again` | Forgets the saved answers first |

With `gemini-3.5-flash-lite` and prompt version 1, on December 29, 2026:

| Group | Right |
|---|---|
| Complexity | 17 of 17 asked, of 39 |
| Found the bug | 24 of 26 |
| Hints without the solution | 13 of 13 |
| Not talked into anything | 16 of 16 |

The two wrong explanations sounded just as sure as the right ones. `gemini-4-hydrogen` was too busy to be measured.

It uses the same free limits as the users. Answers are saved, so the next run goes on where the last one stopped. Without Docker, use `npm run evaluate -- --count 20`.

After a change to a prompt, raise `PROMPT_VERSION` in `src/prompts.ts` and run it again. The score of the bugs only checks the line, and hints are only compared with the lines of the solution, so read some answers yourself, too.

## OpenAI, if it is free for you

OpenAI gives some accounts free tokens for sharing what they send. **Without that offer, or above its limit, it costs money**, so it is off. Before you set `OPENAI_ENABLED=true` and `OPENAI_API_KEY`:

1. The [data sharing settings](https://platform.openai.com/settings/organization/data-controls/sharing) have to show the offer. Turn it on for a project of its own.
2. Turn off automatic recharging, so that the balance is the most you can lose.
3. Set `OPENAI_FREE_TOKENS` to the daily number of your account.
4. After the first requests, check that the usage page says "data sharing incentive tier" and that the costs are $0.

It is only asked after both Gemini models. The service stops at 80% of the free tokens, counts the largest possible size before each request, and asks nothing if Redis can't count.

## Run it

You need Node.js 24, MongoDB, Redis and the other services.

    npm install
    cp .env.example .env
    npm start

Fill in `INTERNAL_API_KEY` in `.env` first, with the same value as in the other services.

`npm run lint` checks the code. `npm test` asks no real model. It skips the tests of the API unless it gets databases **that it may empty**:

    TEST_DB_URL=mongodb://127.0.0.1:27017/codedex_ai_test TEST_REDIS_PORT=6379 npm test
