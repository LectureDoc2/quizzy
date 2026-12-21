// A synchronous renderer cannot be interrupted by a timer on its own thread.
import { parentPort } from 'node:worker_threads';
import { prepareQuiz } from '../src/quiz-pipeline.js';

parentPort.on('message', quiz => parentPort.postMessage(prepareQuiz(quiz)));
