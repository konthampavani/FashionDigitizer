# Fashion Digitizer Backend

Node.js + Express backend for the Fashion Digitizer app. This service:

- Accepts outfit photos and detects wearable items with GPT‑4.1‑mini (vision).
- Crops and enhances individual items with `sharp`.
- Generates product‑style images using `gpt-image-1`.

## Prerequisites

- Node.js 18+ recommended
- An OpenAI API key with access to GPT‑4.1‑mini (or equivalent) and GPT Image models

## Setup

```bash
cd backend
npm install
```

Create a `.env` file in `backend/` (one is provided as a template):

```env
OPENAI_API_KEY=sk-your-key-here
PORT=3001
```

## Running the backend

From the `backend/` folder:

```bash
npm start
```

The server will listen on:

```text
http://localhost:3001
```

## Running the frontend

In another terminal, from the project root:

```bash
npm start
```

The React app will continue to run on its usual port (e.g. `http://localhost:3000`) and will call the backend at `http://localhost:3001`.

