import type { AgentActor, AgentResult } from '../../types/agent';
import type { OutputData } from '../../types/data-formats/output-data';
import { createDocumentAgentSession } from '../../src/shared/agent/document-session';
import { createHeadlessAgentSetup, loadStoredDocument } from '../../src/view/agent-runtime';
import type { PlainPage } from './private-page-crypto';

export interface PrivateBatch {
  commands: unknown[];
  expectRevision?: string;
}

/**
 * Les commandes d'un agent (celles de blok_execute) sur une page privée déchiffrée, ici dans l'app :
 * la clé et le texte clair n'en sortent pas. Rend le reçu du moteur et la page modifiée, ou null si
 * rien n'a changé (lot refusé, ou lecture seule).
 */
export async function editPrivatePage(page: PlainPage, batch: PrivateBatch, actor: AgentActor): Promise<{ result: AgentResult; page: PlainPage | null }> {
  const setup = createHeadlessAgentSetup();
  const document = loadStoredDocument({ title: page.title, blocks: page.blocks } as OutputData, setup.richTextFieldsFor);
  const session = createDocumentAgentSession({ document, tools: setup.tools, contract: setup.contract, actor, ports: setup.ports });
  const before = session.revision();
  const result = await session.execute(batch);
  if (!result.ok || result.revision === before) return { result, page: null };
  const output = session.output();
  return { result, page: { title: output.title ?? page.title, blocks: output.blocks as PlainPage['blocks'] } };
}
