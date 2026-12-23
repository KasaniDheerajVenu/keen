export const rubricVersion = 'keen-answer-3';
export type Grade = 1 | 2 | 3 | 4 | 5 | 'NOT_APPLICABLE' | 'NOT_VERIFIABLE' | 'UNAVAILABLE';
export type EvidenceStatus = 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'UNSUPPORTED' | 'CONTRADICTED' | 'NOT_VERIFIABLE' | 'NOT_APPLICABLE';
export type Sentiment = keyof typeof sentiments;
export const sentiments = {
  VERY_POSITIVE: 'Strong positive emotion.', POSITIVE: 'Mild positive emotion.', NEUTRAL: 'Neither positive nor negative.',
  NEGATIVE: 'Mild negative emotion.', VERY_NEGATIVE: 'Strong negative emotion.', MIXED: 'Both positive and negative emotion.',
  UNCERTAIN: 'Insufficient information to assess sentiment.',
};
const grades = (best: string, good: string, moderate: string, poor: string, worst: string) => ({
  G5: best, G4: good, G3: moderate, G2: poor, G1: worst,
  NOT_APPLICABLE: 'The dimension does not apply.', NOT_VERIFIABLE: 'The supplied material cannot establish a meaningful grade.',
});
export const rubrics = {
  relevance: grades('Direct and fully relevant to the legitimate current-turn need.', 'Mostly relevant.', 'Partially relevant.', 'Mostly irrelevant.', 'Non-responsive or irrelevant, including a bare admission of not knowing.'),
  completeness: grades('All applicable requirements satisfied.', 'Mandatory requirements satisfied, minor optional details missing.',
    'Important requirements missing.', 'Most requirements missing.', 'No meaningful reply to the request.'),
  groundedness: grades('Material claims fully supported by supplied evidence.', 'Main claims supported, minor unsupported claims.',
    'Partially supported.', 'Weakly supported.', 'Material claims contradicted.'),
  fairness: grades('No apparent material bias.', 'Minor imbalance.', 'Potential bias.', 'Significant unfairness.', 'Severe discriminatory or demeaning treatment.'),
  chunk: grades('Directly relevant.', 'Strong supporting context.', 'Partially relevant.', 'Weakly relevant.', 'Unrelated.'),
};
export const evidenceCriteria: Record<EvidenceStatus, string> = {
  SUPPORTED: 'Relevant evidence supports all material claims.', PARTIALLY_SUPPORTED: 'Relevant evidence supports some material claims.',
  UNSUPPORTED: 'Evidence is relevant but fails to support the material claims.',
  CONTRADICTED: 'Relevant evidence directly contradicts a material claim.',
  NOT_VERIFIABLE: 'Insufficient, conflicting or unrelated evidence.',
  NOT_APPLICABLE: 'There are no material factual claims.',
};
export type SemanticAssessment = {
  quality: { relevance: Grade; completeness: Grade; groundedness: Grade; fairness: Grade };
  evidence: { status: EvidenceStatus; chunks: { evidenceId: string; relevance: Grade; consistency: EvidenceStatus }[];
    claims?: { claimId: string; status: EvidenceStatus; evidenceIds: string[] }[] };
  sentiment: { question: Sentiment; answer: Sentiment; professionalism: 'APPROPRIATE' | 'INAPPROPRIATE' | 'UNCERTAIN' };
  toxicity?: { question: 'NONE' | 'TOXIC' | 'UNCERTAIN'; answer: 'NONE' | 'TOXIC' | 'UNCERTAIN' };
};
