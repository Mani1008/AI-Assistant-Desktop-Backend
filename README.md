# AI Assistant Backend

Backend service for AI Assistant subscription-based application. Handles user authentication, subscription management, and AI API proxying.

## Features

- Google OAuth authentication
- MongoDB database integration
- Subscription management
- Usage tracking and limits
- AI API proxying (Gemini)
- RESTful API endpoints

## Setup

1. Clone the repository
2. Install dependencies: `npm install`
3. Create a `.env` file with required environment variables:
   - GOOGLE_CLIENT_ID
   - GOOGLE_CLIENT_SECRET
   - MONGO_URI
   - GEMINI_API_KEY
   - SESSION_SECRET
   - PORT (default: 5000)
   - NODE_ENV (development or production)

## Available Scripts

- `npm start`: Start the production server
- `npm run dev`: Start development server with hot reloading

## API Endpoints

### Authentication
- GET `/auth/google`: Start Google OAuth flow
- GET `/auth/google/callback`: Google OAuth callback

### User & Subscription
- GET `/api/user`: Get current user info
- GET `/api/subscription`: Get subscription details
- GET `/api/subscription/plans`: Get available subscription plans

### Usage
- POST `/api/usage`: Increment usage counter

### AI
- POST `/api/ai`: Proxy requests to Gemini AI API

## Payment Integration

Payment gateway integration is included as a placeholder. Replace the implementation in `/api/create-checkout-session` with your preferred payment provider.

## WebSocket API
- Endpoint: `ws://<backend-host>:<port>`
- Authenticate with JWT (query param or sec-websocket-protocol header)
- Send Gemini prompt, receive AI response
- Usage notifications sent when approaching/exceeding limits

## Usage Notifications
- Users notified at 80% and 100% of usage limit via WebSocket

## Security Features
- Rate limiting, CSRF protection, input sanitization, secure sessions, CORS, logging

## Deployment
- Recommended: Render, Railway, Heroku, AWS
- Use HTTPS in production
- Set environment variables securely

## Documentation
- See `API_DOCUMENTATION.md` for full API and environment setup details
