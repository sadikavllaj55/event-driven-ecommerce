# Assistant Event Schemas

The Assistant Service publishes the two routing keys below to the durable
`orders` topic exchange. The routing key identifies the event; the JSON body is
the payload itself, not an envelope. These schemas describe the current
producer contract. The publisher serializes payloads but does not validate
them against JSON Schema at runtime.

## `assistant.handoff.requested`

Enqueued to the transactional outbox in the same transaction as the support
ticket; the relay publishes it after commit. The Notification Service consumes
this event; its current implementation simulates support/customer emails and
looks up the customer using `userId`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Assistant handoff requested",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "ticketId",
    "requestedAt",
    "userId",
    "conversationId",
    "reason",
    "intent",
    "language",
    "transcript"
  ],
  "properties": {
    "ticketId": { "type": "string", "format": "uuid" },
    "requestedAt": { "type": "string", "format": "date-time" },
    "userId": { "type": "string" },
    "conversationId": { "type": "string", "format": "uuid" },
    "reason": { "type": "string" },
    "intent": {
      "oneOf": [
        {
          "type": "string",
          "enum": [
            "order_status",
            "product_search",
            "product_question",
            "cart_favorites",
            "policy_question",
            "selling_help",
            "account_help",
            "complaint",
            "chitchat",
            "out_of_scope"
          ]
        },
        { "type": "null" }
      ]
    },
    "language": { "type": "string" },
    "transcript": {
      "type": "array",
      "maxItems": 20,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["role", "content"],
        "properties": {
          "role": { "type": "string", "enum": ["user", "assistant"] },
          "content": { "type": "string" }
        }
      }
    }
  }
}
```

Each transcript is limited to the last 20 turns and each message's content is
passed through the Assistant Service's PII redactor. The event includes
`userId` and `conversationId` for support processing; it does not include an
email address. `reason` and `language` are strings and are not restricted to
enumerated values by the event publisher.

## `assistant.feedback.submitted`

Enqueued to the transactional outbox in the same transaction as the feedback
database write; the relay publishes it after commit. No RabbitMQ consumer for
this routing key is currently registered in this repository.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Assistant feedback submitted",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "messageId",
    "conversationId",
    "rating",
    "hasComment",
    "intent",
    "models",
    "promptVersion",
    "submittedAt"
  ],
  "properties": {
    "messageId": { "type": "string", "format": "uuid" },
    "conversationId": { "type": "string", "format": "uuid" },
    "rating": { "type": "string", "enum": ["up", "down"] },
    "hasComment": { "type": "boolean" },
    "intent": {
      "oneOf": [
        {
          "type": "string",
          "enum": [
            "order_status",
            "product_search",
            "product_question",
            "cart_favorites",
            "policy_question",
            "selling_help",
            "account_help",
            "complaint",
            "chitchat",
            "out_of_scope"
          ]
        },
        { "type": "null" }
      ]
    },
    "models": { "type": "array", "items": { "type": "string" } },
    "promptVersion": { "type": ["string", "null"] },
    "submittedAt": { "type": "string", "format": "date-time" }
  }
}
```

The payload deliberately omits the feedback comment and `userId`; `hasComment`
only indicates whether a comment was supplied. The comment remains in the
Assistant Service database, subject to its retention policy.

## AMQP metadata and evolution

Both events are published as persistent `application/json` messages with the
outbox row UUID as AMQP `message_id`. The publisher also sets the AMQP
timestamp; this is broker metadata, not a payload field. There is currently
no `schemaVersion` field in either payload. Keep the payload and envelope
distinct: for example, feedback's payload `messageId` identifies the rated
assistant message, while AMQP `message_id` identifies the outbox event.

Sources: [handoff publisher](../services/assistant-service/src/support/tickets.ts),
[feedback publisher](../services/assistant-service/src/api/routes/conversations.ts),
[outbox relay](../services/assistant-service/src/events/outbox.ts), and
[Notification Service consumer](../services/notification-service/src/index.ts).
