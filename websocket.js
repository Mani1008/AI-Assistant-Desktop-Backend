const jwt = require('jsonwebtoken');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const User = require('./models/User'); // Adjust path if needed
const SubscriptionPlan = require('./models/SubscriptionPlan'); // Adjust path if needed

module.exports = function(server) {
    const WebSocket = require('ws');
    const wss = new WebSocket.Server({ server });

    wss.on('connection', async function connection(ws, req) {
        // Authenticate user using JWT from query or headers
        let user = null;
        try {
            const token = req.url.includes('token=')
                ? new URLSearchParams(req.url.split('?')[1]).get('token')
                : req.headers['sec-websocket-protocol'];
            if (!token) throw new Error('Missing token');
            const payload = jwt.verify(token, process.env.JWT_SECRET);
            user = await User.findById(payload.userId);
            if (!user) throw new Error('User not found');
        } catch (err) {
            ws.send(JSON.stringify({ error: 'Authentication failed' }));
            ws.close();
            return;
        }

        // Check subscription status and usage limit before allowing API access

        // Notify users when they approach or exceed usage limits
        async function canAccessGemini(user) {
            if (!user.subscription || user.subscription.status !== 'active') {
                return { allowed: false, reason: 'Subscription inactive or expired.' };
            }
            const plan = await SubscriptionPlan.findOne({ name: user.subscription.plan });
            if (!plan) {
                return { allowed: false, reason: 'Subscription plan not found.' };
            }
            // Notify if usage is above 80% of limit
            const usagePercent = (user.usage.current / plan.usageLimit) * 100;
            if (usagePercent >= 80 && usagePercent < 100) {
                ws.send(JSON.stringify({
                    notification: 'You are approaching your usage limit.',
                    usage: user.usage.current,
                    usageLimit: plan.usageLimit,
                    percent: Math.round(usagePercent)
                }));
            }
            if (await user.hasExceededUsageLimit()) {
                ws.send(JSON.stringify({
                    notification: 'You have exceeded your usage limit.',
                    usage: user.usage.current,
                    usageLimit: plan.usageLimit,
                    percent: Math.round(usagePercent)
                }));
                return { allowed: false, reason: 'Usage limit exceeded for your subscription tier.' };
            }
            return { allowed: true };
        }

        ws.on('message', async function incoming(message) {
            // Enforce subscription and usage limits
            const access = await canAccessGemini(user);
            if (!access.allowed) {
                ws.send(JSON.stringify({ error: 'Access denied', details: access.reason }));
                return;
            }
            try {
                // Proxy message to Gemini API
                const genAI = new GoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY });
                const response = await genAI.generate({ prompt: message });
                ws.send(JSON.stringify({ response }));
                // Track usage per user
                await user.incrementUsage(1);
            } catch (err) {
                ws.send(JSON.stringify({ error: 'Gemini API error', details: err.message }));
            }
        });
    });

    return wss;
};
