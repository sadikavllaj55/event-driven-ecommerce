# Application Architecture

This document explains the frontend code under `frontend/src` and how it connects to the Assistant Service. For a detailed frontend guide and verification details, see [frontend-architecture.md](frontend-architecture.md).

## Big Picture

The frontend is a React single-page application. React builds the screens in the browser. React Router selects a screen for the current URL. Pages use shared hooks to request or change backend data. API modules send those requests to the API gateway, and TanStack Query keeps server data cached between renders.

```mermaid
flowchart TD
	Entry[main.tsx<br/>starts React and shared providers]
	App[App.tsx<br/>matches URL to route]
	Guard[RequireAuth<br/>checks signed-in user and role]
	Layout[Layout<br/>shared header, main area, footer]
	Page[Page<br/>renders a screen]
	Component[Components<br/>reusable interface elements]
	Hook[Hooks<br/>load data and run actions]
	Cache[TanStack Query<br/>server-data cache]
	Keys[queryKeys.ts<br/>cache entry names]
	Endpoint[API module<br/>typed endpoint function]
	Client[Axios client<br/>adds token and sends request]
	Schema[Zod schema<br/>checks response data]
	Gateway[API gateway]
	Services[Backend services]

	Entry --> App
	App --> Guard
	App --> Layout --> Page
	Guard --> Layout
	Page --> Component
	Page --> Hook
	Hook <--> Cache
	Cache -. identifies data by .-> Keys
	Hook --> Endpoint --> Client --> Gateway --> Services
	Services --> Gateway --> Client --> Schema --> Endpoint
```

The boxes above describe responsibilities, not separate frontend servers. The frontend layers all run in the browser; the API gateway and backend services run separately.

## Source Tree

```text
frontend/src/
|-- main.tsx                 Application entry point and shared providers
|-- App.tsx                  URL-to-page routing and route groups
|-- api/                     HTTP endpoint functions, schemas, and query keys
|-- auth/                    Current user state and route access guard
|-- components/              Reusable UI, forms, and shared site layout
|   `-- layout/              Header/footer layout and route error boundary
|-- constants/               Route names and product display values
|-- hooks/                   Reusable server-data and feature behavior
|-- pages/                   Screens grouped by buyer, seller, admin, and static content
|-- test/                    Shared test setup and rendering helpers
|-- types/                   Shared TypeScript domain and API types
|-- utils/                   Small cross-feature helpers, such as error messages
|-- assets/                  Images and other bundled frontend assets
|-- index.css                Global styles and Tailwind entry point
`-- App.css                  App-level styles
```

### Entry and Routing

- `main.tsx` mounts React in the HTML root. It provides the shared TanStack Query client, browser router, authentication context, and toast notifications to the rest of the app.
- `App.tsx` maps route patterns from `constants/routes.ts` to page components. The layout is shared across screens. Less frequently visited pages are lazy-loaded so they do not all have to download before the home page renders.
- `auth/RequireAuth.tsx` prevents guests from entering signed-in routes and checks roles for admin routes. This improves navigation and user experience; it does not replace authorization in the gateway or backend.
- `components/layout/` contains the shared site frame and a route error boundary. The layout provides a loading fallback while a lazy page is downloaded and displays a recovery message if rendering that page fails.
- Unknown URLs are handled by the not-found route in `App.tsx`.

### Pages and Components

`pages/` contains URL-level screens. The top level contains buyer-facing screens such as browse, cart, orders, profile, and seller shop. `pages/seller/` contains listing creation, editing, and management. `pages/admin/` contains administration screens. `pages/static/` contains informational pages that share a common static-page component.

`components/` contains interface pieces used by one or more pages. Examples include `ProductCard`, `FavoriteButton`, `ProductForm`, and `ImageUploader`. Components can own temporary presentation state, but server-owned data should normally be loaded through a hook and the shared query cache.

### Hooks and Data Ownership

`hooks/` packages behavior that pages need:

- `useCart` loads the current user's cart and exposes add, remove, and checkout mutations.
- `useFavorites` loads and changes favorites only when a user is signed in.
- `useOrders` loads order history and polls while an order is still processing.
- `useCartProducts` loads product details needed to display cart lines.
- `useImageUpload` uploads selected files and keeps track of which files remain after a partial failure.
- `usePublicSettings` loads settings used by public-facing controls such as the image limit.
- `useDebounce` waits for input to settle before search requests are made.

There are two main kinds of state:

- **Server state** is data owned by the backend: products, a cart, favorites, or orders. TanStack Query fetches it, caches it, and refreshes it after mutations.
- **Local UI state** is short-lived state owned by a component: a form value, selected gallery image, or checkout confirmation. React state hooks manage it.

Keeping server state in one query cache avoids copying it into multiple components and helps the UI stay synchronized after changes.

### API Boundary and Types

`api/` separates HTTP details from pages:

- Domain files such as `cart.ts`, `orders.ts`, and `products.ts` define endpoint functions and response types.
- `client.ts` configures Axios with the API base URL, bearer-token attachment, and handling for unauthorized responses.
- `schemas.ts` uses Zod to check important untrusted JSON responses at runtime. TypeScript types alone do not validate data that arrives over HTTP.
- `queryKeys.ts` gives cached responses consistent names. Private keys include the user ID so two signed-in accounts do not share cart, favorites, or order data. Authentication changes remove cached private data.

`types/index.ts` defines shared domain types. Role, product-condition, and order-status types are derived from runtime schemas so compile-time values stay aligned with the values accepted at runtime. `constants/` holds shared route definitions and product display settings rather than request logic.

### Example: Loading the Cart

When someone opens `/cart`, React Router matches the URL in `App.tsx`. The authentication guard sends a guest to login and remembers the requested path. For a signed-in user, `CartPage` calls `useCart`. That hook calls `cartApi.get`, which sends the request through `client.ts`. The gateway returns JSON; `cart.ts` validates it with the cart schema; TanStack Query stores it under that user's cart key; and React renders the resulting cart data.

When checkout succeeds, `useCart` invalidates both the cart and order-history cache entries. `useOrders` then refreshes processing orders every two seconds and stops polling after every order reaches a terminal status.

## Assistant service architecture

The API gateway authenticates assistant requests and forwards them to the
Assistant Service on port 8086, adding the trusted `X-User-ID`. The service
loads conversation history from PostgreSQL, runs a typed agent graph, and uses
local Ollama models. PostgreSQL also holds the pgvector knowledge and product
indexes; Redis supports caches and pending confirmations.

### Agent graph

```mermaid
flowchart TD
    Input[User message] --> GuardIn[guard_in]
    GuardIn -->|safe first-turn candidate| CacheLookup[semantic cache lookup]
    GuardIn -->|otherwise| Classify[classify intent and slots]
    CacheLookup -->|hit| Done[complete response]
    CacheLookup -->|miss| Classify
    Classify -->|unsafe or out of scope| Refuse[refuse]
    Classify -->|human request or complaint| Handoff[handoff]
    Classify -->|missing required details| Clarify[clarify]
    Classify -->|chitchat| Generate[generate]
    Classify -->|KB intent; rewrite if useful| RewriteKB[optional query rewrite]
    RewriteKB --> Retrieve[retrieve KB context]
    Classify -->|KB intent; no rewrite needed| Retrieve
    Classify -->|tool intent; rewrite if useful| RewriteTool[optional query rewrite]
    RewriteTool --> Generate
    Classify -->|tool intent; no rewrite needed| Generate
    Retrieve -->|no sources or tools| Handoff
    Retrieve --> Generate
    Generate -->|authorized tool calls, up to 5 rounds| Tools[tool loop]
    Tools --> Generate
    Generate -->|stream through inline output guard| Verify[verify grounding]
    Verify -->|grounded| Done
    Verify -->|unsupported claim, first attempt| Revise[revise once]
    Revise --> Generate
    Verify -->|still unsupported| Handoff
```

Intent policy controls which tools are available; a turn allows at most five
tool iterations and three parallel calls by default. Write tools create
owner-bound, expiring confirmation actions instead of changing marketplace
state immediately. Input screening, output filtering, and grounding checks
remain in code-controlled paths around model generation. The graph and its
transitions are described in [ADR 0003](./adr/0003-agent-orchestration.md).

### Retrieval and indexing

```mermaid
flowchart LR
    KB[Knowledge Markdown and admin documents] --> Chunk[Parse, chunk, add context]
    Chunk --> EmbedKB[bge-m3 embeddings]
    EmbedKB --> KBStore[(PostgreSQL: kb_chunks + pgvector + full-text)]
    ProductEvents[Product events and reconciliation] --> ProductIndex[Fetch current product, prepare text]
    ProductIndex --> EmbedProduct[bge-m3 embeddings]
    EmbedProduct --> ProductStore[(PostgreSQL: product_embeddings)]
    Question[User question] --> QueryEmbed[Embed query]
    QueryEmbed --> VectorSearch[Vector top 20]
    QueryEmbed --> KeywordSearch[PostgreSQL full-text top 20]
    KBStore --> VectorSearch
    KBStore --> KeywordSearch
    VectorSearch --> Fusion[RRF fusion and relevance gate]
    KeywordSearch --> Fusion
    Fusion --> Context[Grounded context and citations]
    ProductTool[search_products tool call (when selected)] --> KeywordSearchProducts[Product Service keyword search]
    ProductTool --> ProductQueryEmbed[Embed product query]
    ProductQueryEmbed --> ProductSearch[Semantic product search]
    ProductStore --> ProductSearch
    KeywordSearchProducts --> ProductFusion[Merge with RRF]
    ProductSearch --> ProductFusion
    ProductFusion --> ProductCards[Product results]
```

Knowledge documents are chunked with heading-aware boundaries and contextual
prefixes, then stored with both vector and full-text indexes. Retrieval fuses
the top 20 candidates from each method with Reciprocal Rank Fusion (`k = 60`);
the default path gates by cosine similarity, without an LLM reranker. Product
events update the semantic index, while the Product Service's Elasticsearch
index remains the keyword-search source. The `search_products` tool queries
both sources and combines keyword and semantic results with RRF. KB retrieval
is used for policy, selling-help, and account-help intents; marketplace-data
intents use authorized tools. See [ADR 0002](./adr/0002-rag-vector-store.md)
and the [vector-store backup and migration guide](./assistant-vector-store.md).

### Assistant event flow

```mermaid
flowchart LR
    Marketplace[Product and order services] -->|product.*, order.created, stock.*, payment.*| Exchange[RabbitMQ orders exchange]
    Exchange --> Queue[assistant.events durable queue]
    Queue --> Handlers[Idempotent assistant handlers]
    Handlers --> ProductIndex[product_embeddings]
    Handlers --> OrderProjection[assistant_order_projection]
    Handlers --> Notifications[assistant_notifications]
    KBEditors[Knowledge admin] -->|kb.document.updated| Exchange
    Handlers -->|debounced re-ingestion| KBIndex[kb_chunks]
    Ticket[Support ticket + outbox transaction] --> Relay[Outbox relay]
    Relay -->|assistant.handoff.requested| Exchange
    Exchange --> NotificationService[Notification Service]
```

Product events are thin: handlers fetch current product state before indexing,
so delayed or reordered events do not restore stale listings. Order events
update a ranked read model and create one notification for terminal failures.
Consumer idempotency records are committed with handler writes; transient
failures retry before dead-lettering. Support handoffs write a ticket and
outbox row transactionally, then publish `assistant.handoff.requested` with
broker confirmation. See [ADR 0007](./adr/0007-event-driven-assistant.md).
Payload contracts for the Assistant-published routing keys are documented in
[assistant-event-schemas.md](./assistant-event-schemas.md).

## Tests

Tests live alongside their relevant source files as `*.test.ts` or `*.test.tsx`. They use Vitest, React Testing Library, and MSW to exercise user-visible behavior while intercepting HTTP requests. Shared setup and render helpers are in `src/test/`. Full browser-level login and checkout tests are in `frontend/e2e/`, outside `src/`, and use Playwright.
