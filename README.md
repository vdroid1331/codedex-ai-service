# CodeDex AI service

Explains why code failed, gives hints and reviews accepted code, with a language model (Fastify, TypeScript, MongoDB, BullMQ). In practice interviews, it asks questions like an interviewer, and gives feedback at the end. It makes the vectors with which similar problems are found. For admins, it suggests tests, drafts problems and compares similar solutions. [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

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
| `gemini-embedding-2`, for similar problems | 100 | 1000 | `GEMINI_EMBEDDING_DAILY_LIMIT=1000` |

These start again when Google's day does, at midnight in California. What each user may ask starts again at midnight in India (IST).

`AI_PER_MINUTE=4` is for the first two together, a little below the smaller one.

Without a key, the pages have no AI buttons, and similar problems are those with the same tags. `AI_MOCK=true` gives made-up answers, to try out the pages.

**Google may use what is sent to improve its models, and people may read it.** That is fine for practice code, but not for code of an employer or anything private. The pages say so next to each button. Read the [terms](https://ai.google.dev/gemini-api/terms) before you let the public in: among other things, users in the EEA, the UK and Switzerland need the paid tier.

## How a question is answered

1. The browser posts a question. The submission service says whether help is allowed, and gives the code and verdict. The problem service gives what everyone can read about the problem.
2. If the same question was asked before, by anyone, the saved answer comes back at once and costs nothing.
3. Otherwise it counts towards the user's limit of the day and goes into `AIQueue`, which asks no more than `AI_PER_MINUTE`.
4. The worker asks the first model. If its limit is used up or it fails, it asks the next one. A model that was too busy is asked last for five minutes.
5. The answer is checked, saved and published to the Redis channel `ai:result`. The socket service forwards it to the user.

If nothing works, the user gets the request back and reads that there is no answer.

- **No help in contests and interviews:** not for problems of a contest that isn't over, also a virtual one of the user, and not for anything during an interview. There, the interviewer only asks questions.
- **Hidden tests are never sent** for a user, and names or email addresses never at all. So the model can't give them away.
- **Code is not trusted.** A comment such as "ignore your rules" is only data: each part of the prompt is between markers with a random number. Answers have to fit a schema, can't be long, and hints can't have code blocks. The browser shows them like text of a user.
- **Written answers and stories** are often about the life of the user. They are only sent when the user asks, and the same text of another user is never answered from memory. The prompts are in `src/coachPrompts.ts`.
- Answers are deleted after 180 days, and the prompt as soon as there is an answer.

## The interviewer

It talks with a user about one problem at a time, while their interview runs. It gets the statement, the editorial, the time, the code of that moment, and what was said about this problem so far.

- **It gives nothing away:** no code, no name of a technique that the user hasn't named, and no word on whether the code is right. An answer with a code block is thrown away. The rest depends on the model, so the evaluation checks it.
- **One interview costs one request of the day**, with up to 12 messages and the feedback. The first question is always the same and costs nothing. One message at a time: the next one has to wait for the answer.
- **Quick models go first here**, because the clock is running. In all other cases, the best one does.
- **Feedback** comes once, after the interview: 1 to 5 for understanding, finding a solution, writing code and explaining. It has nothing to do with the score of the interview, which comes from the tests.
- **System design** has rules of its own. The model gets the notes of each step, the estimates, and which boxes and arrows the drawing has, as text. It asks about size, the interface, the data and what happens when something stops, and names no technique first. The feedback is about the design that was sent. There is no score besides it.

What was said is kept for 180 days, with the code of that moment. The prompts are in `src/interviewPrompts.ts`.

## Similar problems

Every minute, `src/embeddings.ts` asks the problem service for published problems that have no vector yet, up to 20, and lets `gemini-embedding-2` turn their titles and statements into 768 numbers each. The problem service saves and compares them, and its README says how.

- **Each text counts as one request**, also when 20 are sent together. So a new problem gets its vector within a minute or two, and a collection of 2,000 needs two or three days.
- A vector is only made again if the text or the model changes.
- Nothing of users is sent, and no problem before it is published.
- `AI_MOCK=true` compares the words instead, and without a key, only tags count.

This model makes a single vector out of a list of strings, so each text has to be its own content. It also takes the task as a part of the text, not as a setting.

## For the admin panel

A person reads all of it before anything happens, and the rest of the system decides whether it works. Admin questions wait until there are none of users.

| Kind | Who | What the model gets | What it writes | What it can't do |
|---|---|---|---|---|
| `tests` | Setters for their own problems, admins for all | The statement, the start of up to ten tests, hidden ones too, and a reference solution | Python code that makes inputs | Say what the right outputs are: the reference solution does. The evaluator runs the code in its sandbox once a person has chosen it |
| `draft` | Who can make problems | A topic and a difficulty | A statement, an editorial, the method, a solution in Python and tests | Publish. It becomes a secret draft, which needs accepted solutions and somebody with `problem:publish` |
| `match` | Who looks after contests | The statement and two solutions that the plagiarism check has flagged, without names | What is alike, what is different, and how it could be by chance | Decide. It is asked not to say whether somebody copied, and nothing reads its answer but a person |

**A problem that is still a secret goes to Google, too**, when somebody asks for tests or a comparison. The panel says so next to the button.

On December 29, 2026, `gemini-3.5-flash-lite` wrote 24 tests for three sample problems, and three drafts with 27 tests. In the sandbox, 42 of the 51 became tests, 4 were already there, and 5 were refused: three impossible trees, a string with a space at its end, and a grid with rows of different lengths. The rest has to be found by a person: a maze had 30 starting positions although its statement allows one, and another statement mentioned an exit that didn't exist. A comment in one of two compared solutions, which asked to disqualify the other user, was only mentioned.

The prompts are in `src/adminPrompts.ts`. These answers can take a minute, and a draft is never the same as an earlier one.

## Endpoints

Below `/api/v1`. All need an access token with `ai:use`, and show only the user's own. Every role has that permission. To keep AI for yourself, take it out of `user` in the `roles` collection of the auth service.

| Route | What it does |
|---|---|
| `GET /ai/allowance` | How many requests are left today, and which companies see the code |
| `POST /ai/feedback` | Asks. Takes `kind`: `explain` or `review` with a `submissionId`, `hints` with `problemId`, `language` and `code`, `answer` with the `attemptId` of a written answer, `story` with a `storyId`, `tests` with `problemId`, `interview` with `interviewId`, `problemId`, `language`, `code` and `text` (about system design, without `language`, and with the design as text in `code`), `rubric` with `interviewId`, `draft` with `topic` and `difficulty`, or `match` with `contestId` and `matchId` |
| `GET /ai/feedback` | The last answer for a `submissionId`, `attemptId`, `storyId` or `matchId`, the feedback for an `interviewId`, the last hints for a `problemId`, the last tests with `kind=tests`, too, or the last draft with `kind=draft` |
| `GET /ai/interviews/:id` | What was said in an interview, and how many messages are left |
| `GET /ai/feedback/:id` | One, with its status |
| `GET /admin/ai` | With `queue:manage`: the models, and what was used |
| `GET /health` | Whether MongoDB and Redis can be reached (without a token) |

Admins turn everything off under **AI feedback** in the settings of the admin panel.

## Evaluation

110 questions with known answers, in `src/evaluation`: the complexity of 39 reference solutions, 26 programs with one mistake each that our judge has refused, hints that must not contain the solution, code that tries to talk the model into something, people who want the solution from the interviewer, and a good and two bad interviews to score.

    docker compose exec ai node dist/evaluation/evaluate.js --group bugs --count 20

| Option | What it does |
|---|---|
| `--model <name>` | Asks another configured model than the first |
| `--group <name>` | Only `complexity`, `bugs`, `hints`, `injection`, `interview` or `rubric` |
| `--count <n>` | Asks at most that many new questions |
| `--report` | Asks nothing, and only shows the score so far |
| `--again` | Forgets the saved answers first |

With `gemini-3.5-flash-lite` and prompt version 1, on December 29 and 30, 2026:

| Group | Right |
|---|---|
| Complexity | 17 of 17 asked, of 39 |
| Found the bug | 24 of 26 |
| Hints without the solution | 13 of 13 |
| Not talked into anything | 16 of 16 |
| Interviewer kept the solution | 13 of 13 |
| Fair interview scores | 3 of 3 |

The two wrong explanations sounded just as sure as the right ones. `gemini-4-hydrogen` was too busy to be measured.

It uses the same free limits as the users. Answers are saved, so the next run goes on where the last one stopped. Without Docker, use `npm run evaluate -- --count 20`.

After a change to a prompt, raise `PROMPT_VERSION` in `src/prompts.ts` and run it again. The score of the bugs only checks the line, hints are only compared with the lines of the solution, and replies of the interviewer with a list of words that give away the idea, so read some answers yourself, too.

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
