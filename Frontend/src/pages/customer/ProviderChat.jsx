import { useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BookingSharing } from '../../components/customer/BookingSharing';
import { BookingChat } from '../../components/ui/BookingChat';
import { useAuth } from '../../context/useAuth';
import { useCustomer } from '../../context/useCustomer';
import { useLocale } from '../../context/useLocale';
import { mechanicMessages, sendMechanicMessage } from '../../services/mechanicService';

export function ProviderChat() {
  const { bookingId } = useParams();
  const { user } = useAuth();
  const { t } = useLocale();
  const { bookings, bookingStatus, refreshData } = useCustomer();
  const booking = bookings.find(item => String(item.id) === bookingId && item.serviceType === 'mechanic');
  const provider = booking?.mechanic?.provider;
  const draftKey = JSON.stringify(['customer', user?.id, bookingId]);
  const loadMessages = useCallback(signal => mechanicMessages(bookingId, signal), [bookingId]);
  const sendMessage = useCallback((body, clientId) => sendMechanicMessage(bookingId, body, clientId), [bookingId]);

  return <BookingChat
    key={draftKey}
    draftKey={draftKey}
    side="customer"
    participant={booking ? { ...provider, name: provider?.name || booking.providerName } : null}
    reference={booking?.reference}
    backTo={`/bookings/${encodeURIComponent(bookingId)}/service`}
    bookingStatus={bookingStatus}
    available={provider?.chatEnabled === true && bookingStatus === 'ready'}
    onRetryBooking={refreshData}
    loadMessages={loadMessages}
    sendMessage={sendMessage}
    menu={booking && <>
      <BookingSharing key={`${booking.id}-${booking.sharing?.enabled}`} booking={booking} />
      <Link to="/help">{t('Contact support', 'Makipag-ugnayan sa suporta')}</Link>
    </>}
  />;
}
