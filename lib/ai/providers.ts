import { customProvider } from 'ai';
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

// Ensure models have supportedUrls without stripping prototype methods.
const withSupportedUrls = (model: any) => {
  if (model && (model as any).supportedUrls == null) {
    (model as any).supportedUrls = {};
  }
  return model as any;
};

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
          // Updated to use z-ai/glm-4.5-air:free (requested)
          'chat-model': withSupportedUrls(openrouter.languageModel('z-ai/glm-4.5-air:free')),
          'chat-model-reasoning': withSupportedUrls(openrouter.languageModel('z-ai/glm-4.5-air:free')),
          'title-model': withSupportedUrls(openrouter.languageModel('z-ai/glm-4.5-air:free')),
          'artifact-model': withSupportedUrls(openrouter.languageModel('z-ai/glm-4.5-air:free')),
        },
        imageModels: {
          'small-model': xai.imageModel('grok-2-image'),
        },
      })
    : customProvider({
        // Fallback: original xAI configuration
        languageModels: {
          'chat-model': xai('grok-2-vision-1212'),
          'chat-model-reasoning': xai('grok-3-mini-beta'),
          'title-model': xai('grok-2-1212'),
          'artifact-model': xai('grok-2-1212'),
        },
        imageModels: {
          'small-model': xai.imageModel('grok-2-image'),
        },
      });
