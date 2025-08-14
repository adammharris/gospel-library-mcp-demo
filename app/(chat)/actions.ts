'use server';

import { generateText, type UIMessage } from 'ai';
import { cookies } from 'next/headers';
import {
  deleteMessagesByChatIdAfterTimestamp,
  getMessageById,
  updateChatVisiblityById,
} from '@/lib/db/queries';
import type { VisibilityType } from '@/components/visibility-selector';

export async function saveChatModelAsCookie(model: string) {
  const cookieStore = await cookies();
  cookieStore.set('chat-model', model);
}

export async function generateTitleFromUserMessage({
  message,
}: {
  message: UIMessage;
}) {
  try {
    // Safely derive a textual representation of the first user message.
    // Older / alternate client payloads might omit parts or include non-text parts first.
    const rawParts: any[] = Array.isArray((message as any).parts)
      ? ((message as any).parts as any[])
      : [];
    const firstText = rawParts.find(
      (p) => p && p.type === 'text' && typeof p.text === 'string' && p.text.trim().length > 0,
    )?.text;
    const fallbackText = firstText || (message as any).content || 'New Chat';

    // Create a simple title from the first few words of the message
    const words = fallbackText.trim().split(/\s+/).slice(0, 8).join(' ');
    const title = words.length > 50 ? words.substring(0, 47) + '...' : words;
    
    console.log('Generated simple title:', title);
    return title || 'New Chat';
  } catch (error) {
    console.error('Error generating title:', error);
    // Fallback to a default title if generation fails
    return 'New Chat';
  }
}

export async function deleteTrailingMessages({ id }: { id: string }) {
  const [message] = await getMessageById({ id });

  await deleteMessagesByChatIdAfterTimestamp({
    chatId: message.chatId,
    timestamp: message.createdAt,
  });
}

export async function updateChatVisibility({
  chatId,
  visibility,
}: {
  chatId: string;
  visibility: VisibilityType;
}) {
  await updateChatVisiblityById({ chatId, visibility });
}
