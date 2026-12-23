import type { FastPathInput, FastPathResult } from '../types/layer-2.js';
import { evaluateFastPaths } from './fast-paths.js';

export async function execute(input: FastPathInput): Promise<FastPathResult> {
  return evaluateFastPaths(input);
}
