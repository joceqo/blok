// Only self-identifying credential formats. Business identifiers, contact details,
// source numbers and examples such as "sk-..." are normal document content.
const credential = /\b(?:sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32,}|ant-api\d{2}-[A-Za-z0-9_-]{32,}|[A-Za-z0-9]{48}(?![A-Za-z0-9]))|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g;

export const redactAiSecrets = (text: string): string => text.replace(credential, '[clé masquée]');
