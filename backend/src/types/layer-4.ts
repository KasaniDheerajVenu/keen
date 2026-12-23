export interface DecisionApiNoulQuestion {
  readonly type: 'noul';
  readonly instructions: string;
}
export interface DecisionApiChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}
export interface DecisionApiRequest {
  readonly model: string;
  readonly input: string;
  readonly questions: Readonly<Record<string, DecisionApiNoulQuestion | DecisionApiChoiceQuestion>>;
}

