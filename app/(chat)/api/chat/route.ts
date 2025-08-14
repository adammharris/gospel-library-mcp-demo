import {
  convertToModelMessages,
  createUIMessageStream,
  JsonToSseTransformStream,
  smoothStream,
  // stepCountIs,   // removed: can prematurely end generations before any visible output
  streamText,
} from 'ai';
import { auth, type UserType } from '@/app/(auth)/auth';
import { type RequestHints, systemPrompt } from '@/lib/ai/prompts';
import {
  createStreamId,
  deleteChatById,
  getChatById,
  getMessageCountByUserId,
  getMessagesByChatId,
  saveChat,
  saveMessages,
} from '@/lib/db/queries';
import { convertToUIMessages, generateUUID } from '@/lib/utils';
import { generateTitleFromUserMessage } from '../../actions';
import { createDocument } from '@/lib/ai/tools/create-document';
import { updateDocument } from '@/lib/ai/tools/update-document';
import { requestSuggestions } from '@/lib/ai/tools/request-suggestions';
import { getWeather } from '@/lib/ai/tools/get-weather';
import { queryGospelLibrary } from '@/lib/ai/tools/mcp-gospel-library';
import { isProductionEnvironment } from '@/lib/constants';
import { myProvider } from '@/lib/ai/providers';
import { entitlementsByUserType } from '@/lib/ai/entitlements';
import { postRequestBodySchema, type PostRequestBody } from './schema';
import { geolocation } from '@vercel/functions';
import {
  createResumableStreamContext,
  type ResumableStreamContext,
} from 'resumable-stream';
import { after } from 'next/server';
import { ChatSDKError } from '@/lib/errors';
import type { ChatMessage } from '@/lib/types';
import type { ChatModel } from '@/lib/ai/models';
import type { VisibilityType } from '@/components/visibility-selector';
import { xai } from '@ai-sdk/xai';

export const maxDuration = 60;

let globalStreamContext: ResumableStreamContext | null = null;

export function getStreamContext() {
  if (!globalStreamContext) {
    try {
      globalStreamContext = createResumableStreamContext({
        waitUntil: after,
      });
    } catch (error: any) {
      if (error.message.includes('REDIS_URL')) {
        console.log(
          ' > Resumable streams are disabled due to missing REDIS_URL',
        );
      } else {
        console.error(error);
      }
    }
  }

  return globalStreamContext;
}

export async function POST(request: Request) {
  let requestBody: PostRequestBody;

  try {
    const json = await request.json();
    requestBody = postRequestBodySchema.parse(json);
  } catch (_) {
    return new ChatSDKError('bad_request:api').toResponse();
  }

  try {
    const {
      id,
      message,
      selectedChatModel,
      selectedVisibilityType,
    }: {
      id: string;
      message: ChatMessage;
      selectedChatModel: ChatModel['id'];
      selectedVisibilityType: VisibilityType;
    } = requestBody;

    const session = await auth();

    if (!session?.user) {
      return new ChatSDKError('unauthorized:chat').toResponse();
    }

    const userType: UserType = session.user.type;

    const messageCount = await getMessageCountByUserId({
      id: session.user.id,
      differenceInHours: 24,
    });

    if (messageCount > entitlementsByUserType[userType].maxMessagesPerDay) {
      return new ChatSDKError('rate_limit:chat').toResponse();
    }

    const chat = await getChatById({ id });

    if (!chat) {
      const title = await generateTitleFromUserMessage({
        message,
      });

      await saveChat({
        id,
        userId: session.user.id,
        title,
        visibility: selectedVisibilityType,
      });
    } else {
      if (chat.userId !== session.user.id) {
        return new ChatSDKError('forbidden:chat').toResponse();
      }
    }

    const messagesFromDb = await getMessagesByChatId({ id });
    const uiMessages = [...convertToUIMessages(messagesFromDb), message];

    const { longitude, latitude, city, country } = geolocation(request);

    const requestHints: RequestHints = {
      longitude,
      latitude,
      city,
      country,
    };

    await saveMessages({
      messages: [
        {
          chatId: id,
          id: message.id,
          role: 'user',
          parts: message.parts,
          attachments: [],
          createdAt: new Date(),
        },
      ],
    });

    const streamId = generateUUID();
    await createStreamId({ streamId, chatId: id });

    const stream = createUIMessageStream({
      execute: ({ writer: dataStream }) => {
        console.log('[POST /api/chat] starting stream execution', {
          chatId: id,
          model: selectedChatModel,
          messageCount: uiMessages.length,
        });
        try {
          const withTools = selectedChatModel !== 'chat-model-reasoning';

          const startStream = (enableTools: boolean) =>
            streamText({
              model: myProvider.languageModel(selectedChatModel),
              system: systemPrompt({ selectedChatModel, requestHints }),
              messages: convertToModelMessages(uiMessages),
              experimental_activeTools:
                enableTools && withTools
                  ? [
                      'getWeather',
                      'createDocument',
                      'updateDocument',
                      'requestSuggestions',
                      'queryGospelLibrary',
                    ]
                  : [],
              experimental_transform: smoothStream({ chunking: 'word' }),
              tools:
                enableTools && withTools
                  ? {
                      getWeather,
                      createDocument: createDocument({ session, dataStream }),
                      updateDocument: updateDocument({ session, dataStream }),
                      requestSuggestions: requestSuggestions({
                        session,
                        dataStream,
                      }),
                      queryGospelLibrary,
                    }
                  : undefined,
              experimental_telemetry: {
                isEnabled: isProductionEnvironment,
                functionId: enableTools ? 'stream-text' : 'stream-text-no-tools',
              },
            });

          let result = startStream(true);

          try {
            result.consumeStream();
          } catch (inner) {
            throw inner;
          }

          dataStream.merge(
            result.toUIMessageStream({
              sendReasoning: true,
            }),
          );
        } catch (err: any) {
          if (err?.name === 'AI_UnsupportedModelVersionError') {
            console.warn('[POST /api/chat] Falling back to xAI model due to unsupported spec version for', selectedChatModel);
            try {
              const fallbackResult = streamText({
                model: xai('grok-2-1212'),
                system: systemPrompt({ selectedChatModel: 'chat-model', requestHints }),
                messages: convertToModelMessages(uiMessages),
                experimental_transform: smoothStream({ chunking: 'word' }),
                tools: {
                  getWeather,
                  createDocument: createDocument({ session, dataStream }),
                  updateDocument: updateDocument({ session, dataStream }),
                  requestSuggestions: requestSuggestions({ session, dataStream }),
                  queryGospelLibrary,
                },
                experimental_telemetry: {
                  isEnabled: isProductionEnvironment,
                  functionId: 'stream-text-fallback',
                },
              });
              fallbackResult.consumeStream();
              dataStream.merge(
                fallbackResult.toUIMessageStream({
                  sendReasoning: true,
                }),
              );
              return; // success with fallback
            } catch (fallbackError) {
              console.error('[POST /api/chat] fallback streaming error', fallbackError);
            }
          } else {
            // Retry logic: if OpenRouter lacks tool support, retry without tools once.
            if (typeof err?.message === 'string' && err.message.includes('No endpoints found that support tool use')) {
              console.warn('[POST /api/chat] Retrying without tools due to lack of tool support');
              try {
                const retryResult = streamText({
                  model: myProvider.languageModel(selectedChatModel),
                  system: systemPrompt({ selectedChatModel, requestHints }),
                  messages: convertToModelMessages(uiMessages),
                  experimental_activeTools: [],
                  experimental_transform: smoothStream({ chunking: 'word' }),
                  experimental_telemetry: {
                    isEnabled: isProductionEnvironment,
                    functionId: 'stream-text-retry-no-tools',
                  },
                });
                retryResult.consumeStream();
                dataStream.merge(
                  retryResult.toUIMessageStream({
                    sendReasoning: true,
                  }),
                );
                return;
              } catch (retryErr) {
                console.error('[POST /api/chat] retry without tools failed', retryErr);
              }
            } else {
              console.error('[POST /api/chat] streaming error', err);
            }
          }
          // onError handler below will surface a user-friendly message.
        }
      },
      generateId: generateUUID,
      onFinish: async ({ messages }) => {
        await saveMessages({
          messages: messages.map((message) => ({
            id: message.id,
            role: message.role,
            parts: message.parts,
            createdAt: new Date(),
            attachments: [],
            chatId: id,
          })),
        });
      },
      onError: () => {
        return 'Oops, an error occurred!';
      },
    });

    const streamContext = getStreamContext();

    if (streamContext) {
      return new Response(
        await streamContext.resumableStream(streamId, () =>
          stream.pipeThrough(new JsonToSseTransformStream()),
        ),
      );
    } else {
      return new Response(stream.pipeThrough(new JsonToSseTransformStream()));
    }
  } catch (error) {
    if (error instanceof ChatSDKError) {
      return error.toResponse();
    }
    console.error('Unhandled error in /api/chat POST', error);
  return new ChatSDKError('bad_request:chat', 'Unhandled internal error').toResponse();
  }
}

export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  if (!id) {
    return new ChatSDKError('bad_request:api').toResponse();
  }

  const session = await auth();

  if (!session?.user) {
    return new ChatSDKError('unauthorized:chat').toResponse();
  }

  const chat = await getChatById({ id });

  if (chat.userId !== session.user.id) {
    return new ChatSDKError('forbidden:chat').toResponse();
  }

  const deletedChat = await deleteChatById({ id });

  return Response.json(deletedChat, { status: 200 });
}
