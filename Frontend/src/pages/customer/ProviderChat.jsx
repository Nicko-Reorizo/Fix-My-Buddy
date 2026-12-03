import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, BadgeCheck, CheckCheck, EllipsisVertical, LoaderCircle, MessageCircle, Phone, RefreshCw, Send, Wrench } from 'lucide-react';
import { BookingSharing } from '../../components/customer/BookingSharing';
import { LoadingState } from '../../components/ui/LoadingState';
import { useAuth } from '../../context/useAuth';
import { useCustomer } from '../../context/useCustomer';
import { useLocale } from '../../context/useLocale';
import { mechanicMessages, sendMechanicMessage } from '../../services/mechanicService';
import { safeSupportContact } from '../../utils/accountValidation';
import { tr } from '../../i18n/translations';
import '../../styles/mechanic-chat.css';

const drafts = new Map();
const sendsInFlight = new Set();

export function ProviderChat() {
  const { bookingId } = useParams();
  const { user } = useAuth();
  const draftKey = JSON.stringify([user?.id, bookingId]);
  return <Conversation key={draftKey} bookingId={bookingId} draftKey={draftKey} />;
}

function Conversation({ bookingId, draftKey }) {
  const { bookings, bookingStatus, refreshData } = useCustomer();
  const { t, language } = useLocale();
  const booking = bookings.find(item => String(item.id) === bookingId && item.serviceType === 'mechanic');
  const provider = booking?.mechanic?.provider;
  const name = provider?.name || booking?.providerName;
  const initials = name?.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
  const phone = safeSupportContact(provider).phone;
  const locale = language === 'fil' ? 'fil-PH' : 'en-PH';
  const available = provider?.chatEnabled === true && bookingStatus === 'ready';
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState(() => drafts.get(draftKey)?.text || '');
  const [status, setStatus] = useState('loading');
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [sendError, setSendError] = useState('');
  const [retry, setRetry] = useState(0);
  const sentVersion = useRef(0);
  const mounted = useRef(false);
  const log = useRef(null);
  const composer = useRef(null);
  const chatPanel = useRef(null);
  const followLatest = useRef(true);
  const visibleMessageIds = useRef(null);
  const servicePath = `/bookings/${encodeURIComponent(bookingId)}/service`;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    let pending = false;

    async function load() {
      if (pending) return;
      pending = true;
      const version = sentVersion.current;
      try {
        const items = await mechanicMessages(bookingId, controller.signal);
        if (controller.signal.aborted || version !== sentVersion.current) return;
        setMessages(items);
        setStatus('ready');
        setLoadError('');
        const saved = drafts.get(draftKey);
        if (saved?.clientId && items.some(item => item.clientId === saved.clientId)) {
          drafts.delete(draftKey);
          setDraft(current => current === saved.text ? '' : current);
          setSendError('');
        }
      } catch (problem) {
        if (!controller.signal.aborted) {
          setLoadError(problem.message);
          setStatus(current => current === 'ready' ? current : 'error');
        }
      } finally {
        pending = false;
      }
    }

    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 3000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [available, bookingId, draftKey, retry]);

  useLayoutEffect(() => {
    const messageList = log.current;
    if (!messageList || status !== 'ready') return;
    const previousIds = visibleMessageIds.current;
    const animate = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
    const messageIds = new Set();
    for (const bubble of messageList.querySelectorAll('[data-message-id]')) {
      const id = bubble.dataset.messageId;
      messageIds.add(id);
      if (animate && previousIds && !previousIds.has(id)) bubble.dataset.entering = 'true';
    }
    visibleMessageIds.current = messageIds;
    if (followLatest.current) messageList.scrollTop = messageList.scrollHeight;
  }, [messages, status, available]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const panel = chatPanel.current;
    if (!viewport || !panel) return;
    function fitComposer() {
      const focused = composer.current?.contains(document.activeElement);
      if (focused) {
        panel.style.setProperty('--mechanic-chat-viewport', `${viewport.height}px`);
        composer.current.scrollIntoView({ block: 'nearest' });
      } else {
        panel.style.removeProperty('--mechanic-chat-viewport');
      }
    }
    viewport.addEventListener('resize', fitComposer);
    panel.addEventListener('focusin', fitComposer);
    panel.addEventListener('focusout', fitComposer);
    return () => {
      viewport.removeEventListener('resize', fitComposer);
      panel.removeEventListener('focusin', fitComposer);
      panel.removeEventListener('focusout', fitComposer);
    };
  }, [available]);

  function changeDraft(text) {
    const previous = drafts.get(draftKey);
    setDraft(text);
    if (!text) drafts.delete(draftKey);
    else drafts.set(draftKey, { text, clientId: text.trim() === previous?.text.trim() ? previous.clientId : null });
    setSendError('');
  }

  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sendsInFlight.has(draftKey) || !available || status !== 'ready') return;
    const previous = drafts.get(draftKey);
    const clientId = previous?.clientId || crypto.randomUUID();
    const attempt = { text: draft, clientId };
    drafts.set(draftKey, attempt);
    sendsInFlight.add(draftKey);
    setSending(true);
    setSendError('');
    try {
      const message = await sendMechanicMessage(bookingId, body, clientId);
      if (drafts.get(draftKey) === attempt) drafts.delete(draftKey);
      if (!mounted.current) return;
      sentVersion.current++;
      followLatest.current = true;
      setMessages(current => current.some(item => item.id === message.id) ? current : [...current, message]);
      setDraft('');
    } catch (problem) {
      if (mounted.current) setSendError(problem.message);
    } finally {
      sendsInFlight.delete(draftKey);
      if (mounted.current) setSending(false);
    }
  }

  function refreshMessages() {
    if (status !== 'ready') setStatus('loading');
    setRetry(value => value + 1);
  }


  return (
    <section className="mechanic-chat" ref={chatPanel} aria-label={t('Chat with your mechanic', 'Makipag-chat sa iyong mekaniko')}>
      <header className="mechanic-chat-header">
        <Link className="mechanic-chat-icon" to={servicePath} aria-label={t('Back to service status', 'Bumalik sa status ng serbisyo')} title={t('Back to service status', 'Bumalik sa status ng serbisyo')}>
          <ArrowLeft size={22} aria-hidden="true" />
        </Link>
        <div className="mechanic-chat-avatar" aria-hidden="true">{initials || <Wrench size={19} />}</div>
        <div className="mechanic-chat-identity">
          <h1>{name || t('Chat with your mechanic', 'Makipag-chat sa iyong mekaniko')}</h1>
          {booking && <p>
            {provider?.verified === true && <span><BadgeCheck size={15} aria-hidden="true" />{t('Verified mechanic', 'Beripikadong mekaniko')}</span>}
            {booking.reference && <span>{booking.reference}</span>}
          </p>}
        </div>
        {phone && <a className="mechanic-chat-icon" href={`tel:${phone}`} aria-label={t('Call mechanic', 'Tawagan ang mekaniko')} title={t('Call mechanic', 'Tawagan ang mekaniko')}>
          <Phone size={20} aria-hidden="true" />
        </a>}
        {booking && <details className="mechanic-chat-menu" onKeyDown={event => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }}>
          <summary className="mechanic-chat-icon" aria-label={t('Conversation options', 'Mga opsyon sa usapan')} title={t('Conversation options', 'Mga opsyon sa usapan')}>
            <EllipsisVertical size={22} aria-hidden="true" />
          </summary>
          <div className="mechanic-chat-menu-content">
            <BookingSharing key={`${booking.id}-${booking.sharing?.enabled}`} booking={booking} />
            <Link to="/help">{t('Contact support', 'Makipag-ugnayan sa suporta')}</Link>
          </div>
        </details>}
      </header>

      {bookingStatus === 'loading' ? <div className="mechanic-chat-state"><LoadingState /></div>
        : bookingStatus !== 'ready' ? <div className="mechanic-chat-state" role="status">
          <p>{t('Couldn’t load this booking.', 'Hindi makuha ang booking na ito.')}</p>
          <button type="button" className="mechanic-chat-retry" onClick={refreshData}>{t('Try again', 'Subukan muli')}</button>
        </div>
        : !available ? <p className="mechanic-chat-state">{t('Messaging is unavailable for this booking.', 'Hindi available ang chat para sa booking na ito.')}</p>
        : <>
          <div ref={log} className="mechanic-chat-messages" role="log" aria-label={t('Messages', 'Mga mensahe')} onScroll={event => {
            const element = event.currentTarget;
            followLatest.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
          }}>
            {status === 'loading' && <div className="mechanic-chat-state"><LoadingState /></div>}
            {status === 'ready' && !messages.length && (
              <p className="mechanic-chat-state"><MessageCircle size={25} aria-hidden="true" />{t('No messages yet. Send a message to your mechanic.', 'Wala pang mensahe. Magpadala ng mensahe sa mekaniko.')}</p>
            )}
            {messages.map((message, index) => {
              const day = formatChatDate(message.createdAt, locale, 'dateStyle', 'medium');
              const previous = messages[index - 1];
              const newDay = Boolean(day && day !== formatChatDate(previous?.createdAt, locale, 'dateStyle', 'medium'));
              const time = formatChatDate(message.createdAt, locale, 'timeStyle', 'short');
              const read = message.sender === 'customer' && formatChatDate(message.readAt, locale, 'timeStyle', 'short');
              return <Fragment key={message.id}>
                {newDay && <div className="mechanic-chat-day"><time dateTime={message.createdAt}>{day}</time></div>}
                <article className="mechanic-chat-bubble" data-message-id={message.id} data-sender={message.sender}
                  data-grouped={!newDay && previous?.sender === message.sender}
                  onAnimationEnd={event => {
                    if (event.target === event.currentTarget) delete event.currentTarget.dataset.entering;
                  }}>
                  <span className="sr-only">{message.sender === 'customer' ? t('You', 'Ikaw') : name || t('Mechanic', 'Mekaniko')}</span>
                  <p>{message.body}</p>
                  {(time || read) && <div className="mechanic-chat-message-meta">
                    {time && <time dateTime={message.createdAt}>{time}</time>}
                    {read && <span className="mechanic-chat-read" title={`${t('Read', 'Nabasa')} · ${read}`}>
                      <CheckCheck size={16} aria-hidden="true" /><span className="sr-only">{t('Read', 'Nabasa')} · {read}</span>
                    </span>}
                  </div>}
                </article>
              </Fragment>;
            })}
          </div>
          <form className="mechanic-chat-composer" ref={composer} onSubmit={send}>
            {loadError && <div className="mechanic-chat-feedback">
              <p role="alert">{tr(loadError)}</p>
              <button type="button" className="mechanic-chat-retry" onClick={refreshMessages}>
                <RefreshCw size={16} aria-hidden="true" />{t('Retry messages', 'Kunin muli ang mga mensahe')}
              </button>
            </div>}
            {sendError && <p className="mechanic-chat-feedback" role="alert">{tr(sendError)}</p>}
            <label className="sr-only" htmlFor="mechanic-message">{t('Message', 'Mensahe')}</label>
            <textarea id="mechanic-message" rows={1} maxLength={2000} required readOnly={sending} value={draft}
              placeholder={t('Write a message…', 'Sumulat ng mensahe…')} onChange={event => changeDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || !window.matchMedia('(pointer: fine)').matches) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }} />
            <button className="mechanic-chat-icon mechanic-chat-send" type="submit" disabled={!draft.trim() || sending || status !== 'ready'}
              aria-label={sending ? t('Sending…', 'Ipinapadala…') : t('Send message', 'Ipadala ang mensahe')}>
              {sending ? <LoaderCircle className="mechanic-chat-spinner" size={21} aria-hidden="true" /> : <Send className="mechanic-chat-send-icon" size={20} aria-hidden="true" />}
            </button>
            {sending && <span className="sr-only" role="status">{t('Sending message', 'Ipinapadala ang mensahe')}</span>}
          </form>
        </>}
    </section>
  );
}

function formatChatDate(value, locale, option, style) {
  if (!Number.isFinite(Date.parse(value))) return '';
  return new Intl.DateTimeFormat(locale, { [option]: style }).format(new Date(value));
}
