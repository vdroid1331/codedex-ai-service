import { AI_KINDS, LANGUAGES } from 'codedex-shared/contracts';
import mongoose, { type InferSchemaType, Schema } from 'mongoose';

const DAY = 24 * 60 * 60;

const feedbackSchema = new Schema({
    userId: { type: String, required: true },
    kind: { type: String, enum: AI_KINDS, required: true },
    /** Missing for stories, drafts and the feedback on an interview */
    problemId: String,
    /** For explanations and reviews */
    submissionId: String,
    /** For two solutions that look alike */
    matchId: String,
    /** For what is said in an interview, and the feedback on it */
    interviewId: String,
    /** For a written answer */
    attemptId: String,
    /** For a story of the user */
    storyId: String,
    /** What the user said to the interviewer, and their code at that time. About system design, there is no language, and the code is their design as text */
    text: String,
    language: { type: String, enum: LANGUAGES },
    code: String,
    /** The same for the same question, so that its answer can be used again */
    key: { type: String, required: true },
    status: { type: String, enum: ['PENDING', 'DONE', 'FAILED'], default: 'PENDING' },
    /** An interview about system design has other instructions */
    isDesign: { type: Boolean, default: false },
    /** What the model gets to read. Removed once it has answered */
    input: String,
    /** To check the line numbers in the answer */
    lines: { type: Number, required: true },
    content: Schema.Types.Mixed,
    message: String,
    /** The name of the model */
    writtenBy: String,
    promptVersion: { type: String, required: true },
    /** From an earlier answer, so it cost nothing */
    isCached: { type: Boolean, default: false },
    /** The day whose limit it counts for. Missing if it doesn't count */
    countedOn: String
}, { timestamps: true });

feedbackSchema.index({ key: 1, status: 1 });
feedbackSchema.index({ userId: 1, submissionId: 1, createdAt: -1 });
feedbackSchema.index({ userId: 1, problemId: 1, createdAt: -1 });
feedbackSchema.index({ userId: 1, interviewId: 1, createdAt: 1 }, { partialFilterExpression: { interviewId: { $exists: true } } });
feedbackSchema.index({ userId: 1, attemptId: 1, createdAt: -1 }, { partialFilterExpression: { attemptId: { $exists: true } } });
feedbackSchema.index({ userId: 1, storyId: 1, createdAt: -1 }, { partialFilterExpression: { storyId: { $exists: true } } });
feedbackSchema.index({ userId: 1, kind: 1, createdAt: -1 });
// A second click waits for the first one
feedbackSchema.index({ userId: 1, key: 1 }, { unique: true, partialFilterExpression: { status: 'PENDING' } });
feedbackSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * DAY });

export type FeedbackDocument = InferSchemaType<typeof feedbackSchema> & { _id: mongoose.Types.ObjectId };
export const Feedbacks = mongoose.model('Feedback', feedbackSchema);
