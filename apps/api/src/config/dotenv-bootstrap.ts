// Side-effect import: must stay the first import of every entry point so the environment is
// populated before anything reads it.
import { loadEnv } from './load-env';

loadEnv();
