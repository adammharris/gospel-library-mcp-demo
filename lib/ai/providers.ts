import {
  customProvider,
  extractReasoningMiddleware,
  wrapLanguageModel,
} from 'ai';
import { xai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
  artifactModel,
  chatModel,
  reasoningModel,
  titleModel,
} from './models.test';
import { isTestEnvironment } from '../constants';

// We support switching to OpenRouter if an API key is provided. Otherwise fall back to xAI.
const openrouterApiKey = process.env.OPENROUTER_API_KEY;
const useOpenRouter = Boolean(openrouterApiKey);

// Initialize OpenRouter provider lazily to avoid errors when key not present.
const openrouter = openrouterApiKey
  ? createOpenRouter({
      apiKey: openrouterApiKey,
      // Optional headers per OpenRouter guidelines can be added here (Referer, X-Title)
    })
  : null;

// Temporary adapter: the OpenRouter community provider currently exposes LanguageModelV1.
// We cast to any to satisfy the LanguageModelV2 expectation of customProvider.
// This works because the AI SDK consumes only doGenerate/doStream which are present.
// If/when OpenRouter updates to V2, this shim can be removed.
const adapt = (model: any) => model as any; // minimal shim

export const myProvider = isTestEnvironment
  ? customProvider({
      languageModels: {
        'chat-model': chatModel,
        'chat-model-reasoning': reasoningModel,
        'title-model': titleModel,
        'artifact-model': artifactModel,
      },
    })
  : useOpenRouter && openrouter
    ? customProvider({
        languageModels: {
          // OpenRouter model mapping. Using gpt-oss-20b for all textual tasks for now.
          'chat-model': wrapLanguageModel({
            model: adapt(openrouter.languageModel('gpt-oss-20b')),
            middleware: [],
          }),
          'chat-model-reasoning': wrapLanguageModel({
            model: adapt(openrouter.languageModel('gpt-oss-20b')),
            middleware: extractReasoningMiddleware({ tagName: 'think' }),
          }),
          'title-model': wrapLanguageModel({
            model: adapt(openrouter.languageModel('gpt-oss-20b')),
            middleware: [],
          }),
          'artifact-model': wrapLanguageModel({
            model: adapt(openrouter.languageModel('gpt-oss-20b')),
            middleware: [],
          }),
        },
        // Image model not (yet) provided by selected OpenRouter free model. Keep xAI image if XAI key present.
        imageModels: {
          'small-model': xai.imageModel('grok-2-image'),
        },
      })
    : customProvider({
        // Fallback: original xAI configuration
        languageModels: {
          'chat-model': xai('grok-2-vision-1212'),
          'chat-model-reasoning': wrapLanguageModel({
            model: xai('grok-3-mini-beta'),
            middleware: extractReasoningMiddleware({ tagName: 'think' }),
          }),
          'title-model': xai('grok-2-1212'),
          'artifact-model': xai('grok-2-1212'),
        },
        imageModels: {
          'small-model': xai.imageModel('grok-2-image'),
        },
      });
