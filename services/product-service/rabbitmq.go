package main

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	exchangeName             = "orders" // shared topic exchange
	routingKeyProductCreated = "product.created"
)

// ProductChangedEvent is a thin notification (product.updated / product.status_changed /
// product.deleted): consumers fetch the current state, so redelivery and reordering are harmless.
type ProductChangedEvent struct {
	EventID    string    `json:"event_id"`
	ProductID  string    `json:"product_id"`
	Status     string    `json:"status,omitempty"`
	OccurredAt time.Time `json:"occurred_at"`
}

// ProductCreatedEvent is published when a seller creates a product
type ProductCreatedEvent struct {
	ProductID string `json:"product_id"`
	Stock     int    `json:"stock"`
}

// Publisher wraps a RabbitMQ connection and channel
type Publisher struct {
	conn    *amqp.Connection
	channel *amqp.Channel
}

// NewPublisher connects to RabbitMQ and declares the exchange
func NewPublisher(url string) (*Publisher, error) {
	conn, err := amqp.Dial(url)
	if err != nil {
		return nil, err
	}

	ch, err := conn.Channel()
	if err != nil {
		return nil, err
	}

	err = ch.ExchangeDeclare(
		exchangeName, "topic", true, false, false, false, nil,
	)
	if err != nil {
		return nil, err
	}

	log.Println("Connected to RabbitMQ and declared exchange:", exchangeName)
	return &Publisher{conn: conn, channel: ch}, nil
}

// PublishProductCreated publishes a product.created event
func (p *Publisher) PublishProductCreated(productID string, stock int) error {
	event := ProductCreatedEvent{ProductID: productID, Stock: stock}

	body, err := json.Marshal(event)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	err = p.channel.PublishWithContext(ctx,
		exchangeName, routingKeyProductCreated, false, false,
		amqp.Publishing{
			ContentType:  "application/json",
			DeliveryMode: amqp.Persistent,
			Body:         body,
			Timestamp:    time.Now(),
		},
	)
	if err != nil {
		return err
	}

	log.Printf("Published %s event for product %s (stock %d)", routingKeyProductCreated, productID, stock)
	return nil
}

// Close cleanly shuts down
// PublishProductChanged publishes product.updated, product.status_changed or product.deleted.
func (p *Publisher) PublishProductChanged(routingKey, productID, status string) error {
	event := ProductChangedEvent{EventID: uuid.NewString(), ProductID: productID, Status: status, OccurredAt: time.Now().UTC()}
	body, err := json.Marshal(event)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	err = p.channel.PublishWithContext(ctx,
		exchangeName, routingKey, false, false,
		amqp.Publishing{
			ContentType:  "application/json",
			DeliveryMode: amqp.Persistent,
			MessageId:    event.EventID, // consumers deduplicate on this
			Body:         body,
			Timestamp:    event.OccurredAt,
		},
	)
	if err != nil {
		log.Printf("Publish %s for product %s failed: %v", routingKey, productID, err)
		return err
	}
	log.Printf("Published %s event for product %s", routingKey, productID)
	return nil
}

func (p *Publisher) Close() {
	if p.channel != nil {
		p.channel.Close()
	}
	if p.conn != nil {
		p.conn.Close()
	}
}
