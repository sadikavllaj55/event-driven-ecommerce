import {
  RabbitMQ,
  ROUTING_KEY_PAYMENT_SUCCEEDED,
  ROUTING_KEY_PAYMENT_FAILED,
  ROUTING_KEY_STOCK_FAILED,
  ROUTING_KEY_USER_REGISTERED,
  ROUTING_KEY_ASSISTANT_HANDOFF,
} from './rabbitmq.ts';

const RABBIT_URL =
  process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672/';
const USER_SERVICE_URL = process.env.USER_SERVICE_URL ?? 'http://localhost:8082';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL ?? 'support@marketplace.local';

// Handoff events carry no PII (assistant ADR 0005); the user's email is looked up at send time.
async function lookupUser(userId: string): Promise<{ email?: string; name?: string } | null> {
  try {
    const res = await fetch(`${USER_SERVICE_URL}/users/${encodeURIComponent(userId)}`, { signal: AbortSignal.timeout(5000) });
    return res.ok ? ((await res.json()) as { email?: string; name?: string }) : null;
  } catch {
    return null;
  }
}

// Simulate the support + customer emails for an assistant → human handoff
async function sendHandoffEmails(event: any): Promise<void> {
  const ticket = String(event.ticketId ?? '').slice(0, 8);
  const lastUserMessage = [...(event.transcript ?? [])].reverse().find((m: any) => m.role === 'user')?.content ?? '';
  console.log('');
  console.log('📧 =============== SUPPORT HANDOFF ===============');
  console.log(`   To: ${SUPPORT_EMAIL}`);
  console.log(`   Subject: [Ticket ${ticket}] ${event.reason ?? 'handoff'} (${event.intent ?? 'unknown intent'}, ${event.language ?? 'en'})`);
  console.log(`   User: ${event.userId} · Conversation: ${event.conversationId}`);
  console.log(`   Last message: "${String(lastUserMessage).slice(0, 300)}"`);
  console.log(`   Transcript: ${(event.transcript ?? []).length} message(s)`);
  console.log('   ================================================');

  const user = await lookupUser(event.userId);
  if (user?.email) {
    console.log('📧 =============== HANDOFF CONFIRMATION ===============');
    console.log(`   To: ${user.email}`);
    console.log(`   Subject: We've received your request (ticket ${ticket})`);
    console.log(`   Hi ${user.name ?? 'there'}, our support team has your conversation and will reply within 24 hours.`);
    console.log('   =====================================================');
  } else {
    console.log(`   (no email found for user ${event.userId}; customer confirmation skipped)`);
  }
  console.log('');
}

// Simulate sending a notification (email/SMS/push)
function sendNotification(orderId: string, message: string): void {
  console.log(`📬 [NOTIFICATION] Order ${orderId}: ${message}`);
}

// Simulate sending a verification email
function sendVerificationEmail(event: any): void {
  const verifyUrl = `http://localhost:8082/verify?token=${event.verification_token}`;
  console.log('');
  console.log('📧 =============== VERIFICATION EMAIL ===============');
  console.log(`   To: ${event.email}`);
  console.log(`   Subject: Confirm your email`);
  console.log(`   Hi ${event.name}, please confirm your email:`);
  console.log(`   👉 ${verifyUrl}`);
  console.log('   ==================================================');
  console.log('');
}

async function main() {
  const rabbit = new RabbitMQ();
  await rabbit.connect(RABBIT_URL);

  await rabbit.consume(async (routingKey: string, event: any) => {
    switch (routingKey) {
      case ROUTING_KEY_PAYMENT_SUCCEEDED:
        sendNotification(
          event.order_id,
          `Your order is confirmed and paid! Amount: ${event.amount}. Thank you! ✅`,
        );
        break;

      case ROUTING_KEY_PAYMENT_FAILED:
        sendNotification(
          event.order_id,
          `Payment failed: ${event.reason ?? 'unknown reason'}. Please try again. ❌`,
        );
        break;

      case ROUTING_KEY_STOCK_FAILED:
        sendNotification(
          event.order_id,
          `Sorry, the item is out of stock. Your order could not be completed. ❌`,
        );
        break;

      case ROUTING_KEY_USER_REGISTERED:
        sendVerificationEmail(event);
        break;

      case ROUTING_KEY_ASSISTANT_HANDOFF:
        await sendHandoffEmails(event);
        break;

      default:
        console.log(`Ignoring unknown routing key: ${routingKey}`);
    }
  });

  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('Shutting down...');
    await rabbit.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
