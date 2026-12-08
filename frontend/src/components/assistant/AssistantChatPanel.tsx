import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  assistantApi,
  type AssistantConversation,
  type AssistantStreamEvent,
} from '../../api/assistant';
import {
  assistantCitationSchema,
} from '../../api/schemas';
import AssistantCards from './AssistantCards';
import SafeMarkdown from './SafeMarkdown';
import { useLocale } from '../../localization/LocaleContext';

interface Citation {
  index: number;
  title: string;
  url?: string;
  snippet?: string;
}

interface ChatMessage {
  key: string;
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  cards: unknown[];
  citations: Citation[];
  clarification?: { question: string; options: string[] };
  handoff?: { ticketId: string; reason: string };
  feedback?: 'up' | 'down' | null;
  finishReason?: string | null;
}

interface AttachedImage {
  file: File;
  previewUrl: string;
}

interface Props {
  compact?: boolean;
  initialConversationId?: string | null;
  onConversationChange?: (id: string) => void;
  onActivity?: () => void;
  contextProductName?: string;
  focusOnVisible?: boolean;
}

interface SpeechRecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionResults {
  length: number;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEventLike {
  results: SpeechRecognitionResults;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: Event) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const browserWindow = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition;
}

const defaultSuggestions = [
  'Where is my order?',
  'What is your return policy?',
  'Help me find an item',
];

function messageKey() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function fromHistory(conversation: AssistantConversation): ChatMessage[] {
  return conversation.messages.map((message) => ({
    key: message.id,
    id: message.id,
    role: message.role,
    content: message.content,
    cards: message.cards,
    citations: message.citations.flatMap((citation) => {
      const parsed = assistantCitationSchema.safeParse(citation);
      return parsed.success ? [parsed.data] : [];
    }),
    feedback: message.feedback,
    finishReason: message.finishReason,
  }));
}

function safeCitationUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, window.location.origin);
    if (url.protocol === 'https:' || url.protocol === 'http:') return value;
  } catch {
    return undefined;
  }
  return undefined;
}

function FeedbackControls({
  message,
  onSave,
}: {
  message: ChatMessage;
  onSave: (rating: 'up' | 'down', comment?: string) => Promise<void>;
}) {
  const { t } = useLocale();
  const [rating, setRating] = useState<'up' | 'down' | null>(message.feedback ?? null);
  const [comment, setComment] = useState('');
  const [commentOpen, setCommentOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  async function submit(nextRating: 'up' | 'down', nextComment?: string) {
    setSaving(true);
    try {
      await onSave(nextRating, nextComment);
      setRating(nextRating);
      setCommentOpen(false);
      setComment('');
      toast.success(t('Thanks for your feedback'));
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : 'Could not save feedback'));
    } finally {
      setSaving(false);
    }
  }

  if (!message.id) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-gray-500">{t('Was this helpful?')}</span>
      <button
        type="button"
        aria-label={t('Helpful')}
        aria-pressed={rating === 'up'}
        disabled={saving}
        onClick={() => void submit('up')}
        className="rounded px-1.5 py-1 hover:bg-gray-100 aria-pressed:text-[var(--market-primary)]"
      >
        👍
      </button>
      <button
        type="button"
        aria-label={t('Not helpful')}
        aria-pressed={rating === 'down'}
        disabled={saving}
        onClick={() => void submit('down')}
        className="rounded px-1.5 py-1 hover:bg-gray-100 aria-pressed:text-[var(--market-primary)]"
      >
        👎
      </button>
      <button
        type="button"
        onClick={() => setCommentOpen((open) => !open)}
        className="rounded px-1.5 py-1 text-[var(--market-primary)] underline underline-offset-2"
      >
        {t('Add comment')}
      </button>
      {commentOpen && (
        <form
          className="flex w-full gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (rating) void submit(rating, comment);
          }}
        >
          <label className="sr-only" htmlFor={`feedback-${message.id}`}>
            {t('Optional feedback comment')}
          </label>
          <input
            id={`feedback-${message.id}`}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            maxLength={500}
            placeholder={t('Optional comment (choose 👍 or 👎 first)')}
            className="min-w-0 flex-1 rounded-lg border border-gray-300 px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]"
          />
          <button
            type="submit"
            disabled={!rating || saving}
            className="rounded-lg bg-[var(--market-primary)] px-3 py-1.5 font-medium text-white disabled:opacity-50"
          >
            {t('Save')}
          </button>
        </form>
      )}
    </div>
  );
}

function MessageView({
  message,
  isLastAssistant,
  streaming,
  onFeedback,
  onRegenerate,
  onQuickReply,
}: {
  message: ChatMessage;
  isLastAssistant: boolean;
  streaming: boolean;
  onFeedback: (rating: 'up' | 'down', comment?: string) => Promise<void>;
  onRegenerate: () => void;
  onQuickReply: (reply: string) => void;
}) {
  const { t } = useLocale();
  const isUser = message.role === 'user';
  return (
    <li className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <article
        className={`max-w-[94%] rounded-2xl px-4 py-3 text-sm leading-6 shadow-sm sm:max-w-[85%] ${
          isUser
            ? 'bg-[var(--market-primary)] text-white'
            : 'border border-[var(--market-border)] bg-white text-gray-800'
        }`}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        ) : (
          <>
            <div aria-live="polite" aria-relevant="additions text">
              <SafeMarkdown content={message.content} />
            </div>
            {message.handoff && (
              <p className="mt-2 rounded-lg bg-[var(--market-primary-soft)] p-2 text-xs text-[var(--market-ink)]">
                {t('Support request submitted · Reference {id}', { id: message.handoff.ticketId })}
              </p>
            )}
            {message.citations.length > 0 && (
              <details className="mt-3 border-t border-gray-200 pt-2">
                <summary className="cursor-pointer font-medium text-[var(--market-primary)]">
                  {t('Sources')}
                </summary>
                <ol className="mt-2 list-decimal space-y-2 pl-5 text-xs">
                  {message.citations.map((citation) => {
                    const href = safeCitationUrl(citation.url);
                    return (
                      <li key={`${citation.index}-${citation.title}`}>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium underline"
                          >
                            {citation.title}
                          </a>
                        ) : (
                          <span className="font-medium">{citation.title}</span>
                        )}
                        {citation.snippet && <p>{citation.snippet}</p>}
                      </li>
                    );
                  })}
                </ol>
              </details>
            )}
            <AssistantCards cards={message.cards} />
            {message.clarification && (
              <div className="mt-3 space-y-2">
                <p className="font-medium">{message.clarification.question}</p>
                <div className="flex flex-wrap gap-2">
                  {message.clarification.options.map((option) => (
                    <button
                      type="button"
                      key={option}
                      disabled={streaming}
                      onClick={() => onQuickReply(option)}
                      className="min-h-9 rounded-full border border-[var(--market-primary)] px-3 py-1.5 text-xs font-medium text-[var(--market-primary)] hover:bg-[var(--market-primary-soft)] disabled:opacity-50"
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!streaming && (
              <FeedbackControls message={message} onSave={onFeedback} />
            )}
            {isLastAssistant && !streaming && message.content && (
              <button
                type="button"
                onClick={onRegenerate}
                className="mt-2 rounded px-1.5 py-1 text-xs text-[var(--market-primary)] underline underline-offset-2"
              >
                {t('Regenerate')}
              </button>
            )}
          </>
        )}
      </article>
    </li>
  );
}

export default function AssistantChatPanel({
  compact = false,
  initialConversationId = null,
  onConversationChange,
  onActivity,
  contextProductName,
  focusOnVisible = false,
}: Props) {
  const { locale, t } = useLocale();
  const [conversationId, setConversationId] = useState<string | null>(initialConversationId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [selectedImage, setSelectedImage] = useState<AttachedImage | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(Boolean(initialConversationId));
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const messageListRef = useRef<HTMLOListElement>(null);
  const latestAssistantMessage = [...messages].reverse().find((message) => message.role === 'assistant');
  const waitingForSupport = latestAssistantMessage?.finishReason === 'handoff';

  useEffect(() => {
    if (focusOnVisible) inputRef.current?.focus();
  }, [focusOnVisible]);

  useEffect(() => () => {
    abortRef.current?.abort();
    speechRecognitionRef.current?.stop();
  }, []);

  useEffect(() => {
    if (selectedImage) return () => URL.revokeObjectURL(selectedImage.previewUrl);
  }, [selectedImage]);

  useEffect(() => {
    const controller = new AbortController();
    if (!initialConversationId) {
      return () => controller.abort();
    }
    void assistantApi
      .getConversation(initialConversationId, controller.signal)
      .then((conversation) => {
        setConversationId(conversation.id);
        onConversationChange?.(conversation.id);
        setMessages(fromHistory(conversation));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = t(error instanceof Error ? error.message : 'Could not load conversation');
        setErrorMessage(message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingHistory(false);
      });
    return () => controller.abort();
  }, [initialConversationId, onConversationChange, t]);

  useEffect(() => {
    if (!conversationId || !waitingForSupport || isStreaming) return;
    const controller = new AbortController();
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const conversation = await assistantApi.getConversation(conversationId, controller.signal);
        setMessages((current) => {
          const handoffs = new Map(
            current.flatMap((message) => message.id && message.handoff ? [[message.id, message.handoff] as const] : []),
          );
          return fromHistory(conversation).map((message) => ({
            ...message,
            ...(message.id && handoffs.has(message.id) ? { handoff: handoffs.get(message.id) } : {}),
          }));
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setErrorMessage(t(error instanceof Error ? error.message : 'Could not refresh support replies'));
        }
      } finally {
        refreshing = false;
      }
    };
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [conversationId, isStreaming, t, waitingForSupport]);

  useEffect(() => {
    const list = messageListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, streamStatus]);

  function updateMessage(key: string, update: (message: ChatMessage) => ChatMessage) {
    setMessages((current) =>
      current.map((message) => (message.key === key ? update(message) : message)),
    );
  }

  function applyEvent(key: string, event: AssistantStreamEvent) {
    switch (event.type) {
      case 'meta':
        setConversationId(event.data.conversationId);
        onConversationChange?.(event.data.conversationId);
        updateMessage(key, (message) => ({ ...message, id: event.data.messageId }));
        break;
      case 'status':
        setStreamStatus(event.data.message);
        break;
      case 'token':
        setStreamStatus('');
        updateMessage(key, (message) => ({
          ...message,
          content: message.content + event.data.text,
        }));
        break;
      case 'tool_call':
        setStreamStatus(
          event.data.status === 'started'
            ? t('Working on {tool}…', { tool: t(event.data.name.replaceAll('_', ' ')) })
            : '',
        );
        break;
      case 'card':
        updateMessage(key, (message) => ({
          ...message,
          cards: [...message.cards, event.data.card],
        }));
        break;
      case 'citation':
        updateMessage(key, (message) => ({
          ...message,
          citations: [...message.citations, event.data],
        }));
        break;
      case 'clarify':
        updateMessage(key, (message) => ({
          ...message,
          clarification: event.data,
        }));
        break;
      case 'handoff':
        updateMessage(key, (message) => ({
          ...message,
          handoff: event.data,
        }));
        break;
      case 'revise':
        updateMessage(key, (message) => ({
          ...message,
          content: '',
          cards: [],
          citations: [],
        }));
        break;
      case 'error':
        updateMessage(key, (message) => ({
          ...message,
          content: [message.content, event.data.message].filter(Boolean).join('\n\n'),
        }));
        break;
      case 'done':
        updateMessage(key, (message) => ({
          ...message,
          finishReason: event.data.finishReason,
        }));
        setStreamStatus('');
        break;
    }
  }

  async function sendMessage(text: string, addUserMessage = true, image?: File) {
    const userText = text.trim();
    if ((!userText && !image) || isStreaming || loadingHistory) return;
    const assistantKey = messageKey();
    const userKey = messageKey();
    if (addUserMessage) {
      setMessages((current) => [
        ...current,
        {
          key: userKey,
          role: 'user',
          content: userText || t('Find similar items in this image'),
          cards: [],
          citations: [],
        },
        {
          key: assistantKey,
          role: 'assistant',
          content: '',
          cards: [],
          citations: [],
        },
      ]);
    } else {
      setMessages((current) => [
        ...current,
        {
          key: assistantKey,
          role: 'assistant',
          content: '',
          cards: [],
          citations: [],
        },
      ]);
    }
    setErrorMessage('');
    setIsStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let completed = false;
    try {
      let messageToSend = userText;
      if (image) {
        setStreamStatus(t('Analyzing image…'));
        const { description } = await assistantApi.describeImage(image, controller.signal);
        const imagePrompt = t('Find similar items like this: {description}', { description });
        messageToSend = [userText, imagePrompt].filter(Boolean).join('\n\n');
        if (messageToSend.length > 2000) {
          throw new Error(t('Shorten your message to include the image description.'));
        }
        if (addUserMessage) {
          updateMessage(userKey, (message) => ({ ...message, content: messageToSend }));
        }
      }
      for await (const event of assistantApi.streamChat(
        { message: messageToSend, ...(conversationId ? { conversationId } : {}) },
        controller.signal,
      )) {
        applyEvent(assistantKey, event);
        if (event.type === 'done') completed = true;
      }
      if (!completed && !controller.signal.aborted) {
        updateMessage(assistantKey, (message) => ({
          ...message,
          content: message.content || t('The assistant stream ended before a complete response.'),
        }));
      }
      if (completed) onActivity?.();
    } catch (error) {
      if (controller.signal.aborted) {
        updateMessage(assistantKey, (message) => ({
          ...message,
          finishReason: 'aborted',
        }));
      } else {
        const message = t(error instanceof Error ? error.message : 'Could not send your message');
        updateMessage(assistantKey, (current) => ({
          ...current,
          content: current.content || message,
        }));
        setErrorMessage(message);
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setStreamStatus('');
    }
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  function toggleVoiceInput() {
    if (isListening) {
      speechRecognitionRef.current?.stop();
      setIsListening(false);
      return;
    }
    const SpeechRecognition = getSpeechRecognitionConstructor();
    if (!SpeechRecognition) return;
    const recognition = new SpeechRecognition();
    recognition.lang = locale === 'sq' ? 'sq-AL' : locale === 'de' ? 'de-DE' : 'en-US';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = Array.from({ length: event.results.length }, (_, index) => event.results[index])
        .filter((result) => result.isFinal)
        .map((result) => result[0].transcript.trim())
        .filter(Boolean)
        .join(' ');
      if (transcript) {
        setInput((current) => [current.trim(), transcript].filter(Boolean).join(' '));
      }
    };
    recognition.onerror = () => {
      setErrorMessage(t('Voice input failed. Check microphone permissions and try again.'));
      setIsListening(false);
      speechRecognitionRef.current = null;
    };
    recognition.onend = () => {
      setIsListening(false);
      speechRecognitionRef.current = null;
    };
    speechRecognitionRef.current = recognition;
    try {
      recognition.start();
      setErrorMessage('');
      setIsListening(true);
    } catch {
      speechRecognitionRef.current = null;
      setErrorMessage(t('Could not start voice input. Check microphone permissions.'));
    }
  }

  function selectImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) {
      setErrorMessage(t('Choose a JPEG or PNG image.'));
      return;
    }
    if (file.size === 0 || file.size > 2 * 1024 * 1024) {
      setErrorMessage(t('Image must be non-empty and 2 MB or smaller.'));
      return;
    }
    setErrorMessage('');
    setSelectedImage({ file, previewUrl: URL.createObjectURL(file) });
  }

  function regenerate(messageKeyToReplace: string) {
    const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    if (!lastUserMessage) return;
    setMessages((current) => current.filter((message) => message.key !== messageKeyToReplace));
    void sendMessage(lastUserMessage.content, false);
  }

  async function saveFeedback(
    messageId: string,
    rating: 'up' | 'down',
    comment?: string,
  ) {
    await assistantApi.submitFeedback(messageId, rating, comment);
    setMessages((current) =>
      current.map((message) =>
        message.id === messageId ? { ...message, feedback: rating } : message,
      ),
    );
  }

  function submitForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input;
    const image = selectedImage?.file;
    setInput('');
    setSelectedImage(null);
    void sendMessage(text, true, image);
  }

  const suggestions = contextProductName
    ? [
        t('Is {product} true to size?', { product: contextProductName }),
        t('Tell me about {product}', { product: contextProductName }),
        t(defaultSuggestions[0]),
      ]
    : defaultSuggestions.map((suggestion) => t(suggestion));
  const lastAssistantKey = [...messages].reverse().find((message) => message.role === 'assistant')?.key;

  return (
    <section
      aria-label={t('Assistant chat')}
      className={`flex min-h-0 flex-col overflow-hidden bg-white ${
        compact
          ? 'h-full rounded-2xl border border-[var(--market-border)] shadow-2xl'
          : 'h-[min(72vh,850px)] rounded-2xl border border-[var(--market-border)] shadow-sm'
      }`}
    >
      <header className="flex items-center justify-between border-b border-[var(--market-border)] px-4 py-3">
        <div>
          <h2 className="font-semibold text-[var(--market-ink)]">{t('Marketplace assistant')}</h2>
          <p className="text-xs text-gray-500">{t('Answers in your language · your chat is private')}</p>
        </div>
      </header>

      <ol
        ref={messageListRef}
        role="log"
        aria-label={t('Conversation messages')}
        aria-live="polite"
        aria-relevant="additions text"
        className="flex-1 space-y-4 overflow-y-auto p-4"
      >
        {loadingHistory && (
          <li role="status" className="text-sm text-gray-500">
            {t('Loading conversation…')}
          </li>
        )}
        {!loadingHistory && messages.length === 0 && (
          <li className="space-y-4 py-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--market-primary-soft)] text-xl text-[var(--market-primary)]" aria-hidden="true">
              ✦
            </div>
            <div>
              <h3 className="font-semibold text-[var(--market-ink)]">{t('How can I help?')}</h3>
              <p className="mt-1 text-sm text-gray-600">{t('Ask about products, orders, or marketplace policies.')}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {suggestions.map((suggestion) => (
                <button
                  type="button"
                  key={suggestion}
                  disabled={isStreaming}
                  onClick={() => void sendMessage(suggestion)}
                  className="min-h-10 rounded-full border border-[var(--market-border)] px-3 py-2 text-sm text-[var(--market-ink)] hover:border-[var(--market-primary)] hover:bg-[var(--market-primary-soft)] disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </li>
        )}
        {messages.map((message) => (
          <MessageView
            key={message.key}
            message={message}
            isLastAssistant={message.key === lastAssistantKey}
            streaming={isStreaming}
            onFeedback={(rating, comment) =>
              message.id
                ? saveFeedback(message.id, rating, comment)
                : Promise.resolve()
            }
            onRegenerate={() => regenerate(message.key)}
            onQuickReply={(reply) => void sendMessage(reply)}
          />
        ))}
        {streamStatus && (
          <li role="status" className="text-xs text-gray-500">
            {streamStatus}
          </li>
        )}
      </ol>

      {errorMessage && (
        <p role="alert" className="border-t border-red-100 bg-red-50 px-4 py-2 text-sm text-red-800">
          {errorMessage}
        </p>
      )}

      <form onSubmit={submitForm} className="border-t border-[var(--market-border)] p-3">
        {selectedImage && (
          <div className="mb-3 flex items-center gap-3 rounded-lg border border-[var(--market-border)] p-2">
            <img src={selectedImage.previewUrl} alt={selectedImage.file.name} className="h-14 w-14 rounded object-cover" />
            <span className="min-w-0 flex-1 text-sm text-gray-700">
              <span className="block truncate">{selectedImage.file.name}</span>
              <span className="block text-xs text-gray-500">{t('The image is analyzed locally and is not stored.')}</span>
            </span>
            <button
              type="button"
              aria-label={t('Remove image')}
              onClick={() => setSelectedImage(null)}
              className="rounded px-2 py-1 text-sm text-[var(--market-primary)] underline"
            >
              {t('Remove')}
            </button>
          </div>
        )}
        <label htmlFor="assistant-message" className="sr-only">
          {t('Message the assistant')}
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <textarea
            ref={inputRef}
            id="assistant-message"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            maxLength={2000}
            rows={2}
            placeholder={t('Ask a question…')}
            disabled={loadingHistory}
            className="max-h-36 min-h-11 min-w-0 basis-full flex-1 resize-y rounded-xl border border-gray-300 px-3 py-2.5 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-[var(--market-primary)] focus:ring-2 focus:ring-[var(--market-primary)]/20 disabled:bg-gray-100 sm:basis-0"
          />
          <input
            ref={imageInputRef}
            type="file"
            accept="image/jpeg,image/png"
            aria-label={t('Choose an image to find similar items')}
            disabled={isStreaming || loadingHistory}
            onChange={selectImage}
            className="sr-only"
          />
          <button
            type="button"
            aria-label={t('Attach an image')}
            disabled={isStreaming || loadingHistory}
            onClick={() => imageInputRef.current?.click()}
            className="min-h-11 rounded-xl border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {t('Image')}
          </button>
          {getSpeechRecognitionConstructor() && (
            <button
              type="button"
              aria-label={isListening ? t('Stop voice input') : t('Start voice input')}
              aria-pressed={isListening}
              disabled={isStreaming || loadingHistory}
              onClick={toggleVoiceInput}
              className="min-h-11 rounded-xl border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {isListening ? t('Listening…') : t('Voice')}
            </button>
          )}
          {isStreaming ? (
            <button
              type="button"
              onClick={stopGeneration}
              className="min-h-11 rounded-xl border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]"
            >
              {t('Stop')}
            </button>
          ) : (
            <button
              type="submit"
              disabled={(!input.trim() && !selectedImage) || loadingHistory}
              className="min-h-11 rounded-xl bg-[var(--market-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--market-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--market-primary)]"
            >
              {t('Send')}
            </button>
          )}
        </div>
        {getSpeechRecognitionConstructor() && (
          <p className="mt-2 text-xs text-gray-500">
            {t('Voice input uses your browser speech service and requires microphone permission.')}
          </p>
        )}
        <div className="mt-2 flex items-center justify-between gap-3 text-xs text-gray-500">
          <span>{t('Assistant responses can be inaccurate. Verify important details.')}</span>
          <button
            type="button"
            disabled={isStreaming}
            onClick={() => void sendMessage(t('I would like to speak with a human support agent.'))}
            className="shrink-0 rounded px-1 py-1 text-[var(--market-primary)] underline underline-offset-2 disabled:opacity-50"
          >
            {t('Talk to a human')}
          </button>
        </div>
      </form>
    </section>
  );
}
