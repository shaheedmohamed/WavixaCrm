import { chatCache } from './chatCache';
import { chatPrefs } from './chatPrefs';
import { drafts } from './drafts';
import { outboxService } from './outboxService';

/** Remove a cleared conversation from every on-device app store. */
export async function purgeLocalConversations(conversationIds: number[]): Promise<void> {
  const ids = Array.from(new Set(conversationIds.map(Number).filter((id) => id > 0)));
  if (!ids.length) return;

  await chatCache.hydrate();
  const contactJids = ids
    .map((id) => chatCache.findConversation(id)?.contact_jid)
    .filter((jid): jid is string => Boolean(jid));

  // Read staged-file paths before chatCache removes the outbox rows.
  outboxService.removeConversations(ids);
  await Promise.all([
    chatCache.removeConversations(ids),
    drafts.removeConversations(ids),
    chatPrefs.removeConversations(ids, contactJids),
  ]);
}
