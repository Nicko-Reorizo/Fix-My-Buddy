import { useCallback, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BookingChat } from '../../components/ui/BookingChat';
import { useAuth } from '../../context/useAuth';
import { mechanicService } from '../../services/mechanic/mechanicService';
import { validServiceMessage } from '../../utils/activeServiceValidation';

export function MechanicChat() {
  const { jobId } = useParams();
  const { user } = useAuth();
  const draftKey = JSON.stringify(['provider', user?.id, jobId]);
  return <Conversation key={draftKey} draftKey={draftKey} jobId={jobId} />;
}

function Conversation({ draftKey, jobId }) {
  const [job, setJob] = useState(null);
  const channel = job?.type === 'towing' ? 'towing' : 'mechanic';
  const loadMessages = useCallback(async signal => {
    const currentJob = await mechanicService.getJob(jobId, signal);
    if (!currentJob) throw new Error('Couldn’t load this job.');
    if (!signal.aborted) setJob(currentJob);
    const messages = await mechanicService.getMessages(jobId, currentJob.type === 'towing' ? 'towing' : 'mechanic', signal);
    if (!Array.isArray(messages) || !messages.every(validServiceMessage)) {
      throw new Error('Couldn’t load the messages.');
    }
    return messages;
  }, [jobId]);

  const sendMessage = useCallback(async (body, clientId) => {
    const message = await mechanicService.sendMessage(jobId, channel, body, clientId);
    if (!validServiceMessage(message) || message.sender !== 'provider' || message.body !== body) {
      throw new Error('Couldn’t confirm your message. Try again.');
    }
    return message;
  }, [jobId, channel]);

  return <BookingChat
    draftKey={draftKey}
    side="provider"
    participant={job?.customer}
    reference={job?.reference}
    backTo={`/mechanic/jobs/${encodeURIComponent(jobId)}`}
    loadMessages={loadMessages}
    sendMessage={sendMessage}
  />;
}
