require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const session = require('express-session');
const cors = require('cors');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const fs = require('fs');
const path = require('path');
const { configureSecurity, logger } = require('./middleware/security');

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir);
}

// Initialize Express app
const app = express();

// Basic middleware
app.use(express.json({ limit: '1mb' })); // Limit request size
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Configure CORS with more restrictive settings
app.use(cors({
    origin: process.env.NODE_ENV === 'production' 
        ? [process.env.CLIENT_URL] // Restrict to your app domain in production
        : true, // Allow all in development
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
}));

// Configure security middleware
configureSecurity(app);

// Session configuration with enhanced security
app.use(session({ 
    secret: process.env.SESSION_SECRET || 'your-session-secret', 
    resave: false, 
    saveUninitialized: false,
    name: 'cheatingDaddySession', // Custom name (not the default)
    cookie: { 
        secure: process.env.NODE_ENV === 'production',
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000, // 24 hours
        domain: process.env.NODE_ENV === 'production' ? process.env.COOKIE_DOMAIN : undefined
    }
}));

// Passport authentication
app.use(passport.initialize());
app.use(passport.session());

// MongoDB connection with proper error handling and security options
mongoose.connect(process.env.MONGO_URI, { 
    useNewUrlParser: true, 
    useUnifiedTopology: true,
    autoIndex: process.env.NODE_ENV !== 'production', // Don't build indexes in production
    // Prevent MongoDB query selectors exploits
    autoCreate: false, // Don't automatically create collections
    auth: {
        username: process.env.MONGO_USER,
        password: process.env.MONGO_PASSWORD
    },
    ssl: process.env.NODE_ENV === 'production', // Use SSL in production
})
    .then(() => {
        logger.info('MongoDB connected successfully');
        console.log('MongoDB connected successfully');
    })
    .catch(err => {
        logger.error('MongoDB connection error:', err);
        console.error('MongoDB connection error:', err);
        process.exit(1); // Exit if database connection fails
    });

// Subscription plan model
const SubscriptionPlanSchema = new mongoose.Schema({
    name: { type: String, required: true },
    price: { type: Number, required: true },
    usageLimit: { type: Number, required: true }, // Max number of API calls
    features: [String]
}, { timestamps: true });

const SubscriptionPlan = mongoose.model('SubscriptionPlan', SubscriptionPlanSchema);

// Security schema for tracking suspicious activities
const SecurityEventSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    eventType: { 
        type: String, 
        enum: ['login_success', 'login_failure', 'rate_limit_exceeded', 'suspicious_activity', 'password_change']
    },
    ipAddress: { type: String },
    userAgent: { type: String },
    details: { type: Object },
    timestamp: { type: Date, default: Date.now }
});

const SecurityEvent = mongoose.model('SecurityEvent', SecurityEventSchema);

// Enhanced User model with security features
const UserSchema = new mongoose.Schema({
    googleId: { type: String, required: true, unique: true, index: true },
    email: { 
        type: String, 
        required: true, 
        unique: true, 
        index: true,
        trim: true,
        lowercase: true,
        match: [/^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/, 'Please enter a valid email address']
    },
    name: { type: String, required: true, trim: true },
    profilePicture: { type: String },
    role: { 
        type: String, 
        enum: ['user', 'admin'], 
        default: 'user',
        // Make it harder to escalate privileges in MongoDB attacks
        immutable: function() { return this.role === 'admin'; } 
    },
    accountLocked: { type: Boolean, default: false },
    failedLoginAttempts: { type: Number, default: 0 },
    subscription: {
        plan: { type: String, default: 'free' },
        status: { type: String, enum: ['active', 'canceled', 'expired'], default: 'active' },
        startDate: { type: Date, default: Date.now },
        endDate: { type: Date },
        paymentId: { type: String }
    },
    usage: {
        current: { type: Number, default: 0 }, // Current billing period
        total: { type: Number, default: 0 }, // Lifetime
        lastReset: { type: Date, default: Date.now } // For monthly reset
    },
    lastLogin: { type: Date, default: Date.now },
    lastLoginIP: { type: String },
    active: { type: Boolean, default: true },
    twoFactorEnabled: { type: Boolean, default: false },
    // Store previously used IPs for anomaly detection
    knownIPs: [{ 
        ip: { type: String },
        firstSeen: { type: Date, default: Date.now },
        lastSeen: { type: Date, default: Date.now },
        count: { type: Number, default: 1 }
    }]
}, { 
    timestamps: true,
    // Add collection-level validation
    collation: { locale: 'en', strength: 2 } // Case-insensitive indexes
});

// Model method to check if user exceeded usage limits
UserSchema.methods.hasExceededUsageLimit = async function() {
    const plan = await SubscriptionPlan.findOne({ name: this.subscription.plan });
    if (!plan) return false; // Default to allowing if plan not found
    return this.usage.current >= plan.usageLimit;
};

// Model method to increment usage
UserSchema.methods.incrementUsage = async function(amount = 1) {
    this.usage.current += amount;
    this.usage.total += amount;
    await this.save();
    return this.usage;
};

// Reset usage on the first of each month (called via cron job)
UserSchema.statics.resetMonthlyUsage = async function() {
    await this.updateMany(
        {}, 
        { 'usage.current': 0, 'usage.lastReset': new Date() }
    );
    console.log('Reset monthly usage for all users');
};

const User = mongoose.model('User', UserSchema);

// Passport Google OAuth setup
passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: '/auth/google/callback',
}, async (accessToken, refreshToken, profile, done) => {
    let user = await User.findOne({ googleId: profile.id });
    if (!user) {
        user = await User.create({
            googleId: profile.id,
            email: profile.emails[0].value,
            name: profile.displayName,
        });
    }
    return done(null, user);
}));

passport.serializeUser((user, done) => {
    done(null, user.id);
});
passport.deserializeUser(async (id, done) => {
    const user = await User.findById(id);
    done(null, user);
});

// Record security event
const recordSecurityEvent = async (userId, eventType, req, details = {}) => {
    try {
        await SecurityEvent.create({
            userId,
            eventType,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            details
        });
    } catch (error) {
        logger.error('Failed to record security event:', error);
    }
};

// Update known IPs for user
const updateKnownIPs = async (user, ip) => {
    try {
        const knownIP = user.knownIPs.find(entry => entry.ip === ip);
        if (knownIP) {
            knownIP.lastSeen = new Date();
            knownIP.count += 1;
        } else {
            user.knownIPs.push({ ip, firstSeen: new Date(), lastSeen: new Date(), count: 1 });
        }
        await user.save();
    } catch (error) {
        logger.error('Failed to update known IPs:', error);
    }
};

// Google OAuth routes with enhanced security
app.get('/auth/google', 
    (req, res, next) => {
        // Store original state to prevent CSRF
        const state = Math.random().toString(36).substring(2);
        req.session.oauthState = state;
        next();
    },
    passport.authenticate('google', { 
        scope: ['profile', 'email'],
        state: (req) => req.session.oauthState, // Use state parameter for CSRF protection
        prompt: 'select_account' // Always ask which account to use
    })
);

app.get('/auth/google/callback', 
    (req, res, next) => {
        // Verify state parameter to prevent CSRF
        if (req.query.state !== req.session.oauthState) {
            logger.warn(`OAuth state mismatch for IP: ${req.ip}`);
            return res.status(403).send('OAuth state mismatch. Possible CSRF attack.');
        }
        next();
    },
    passport.authenticate('google', { failureRedirect: '/' }),
    async (req, res) => {
        // Record successful login
        await recordSecurityEvent(req.user._id, 'login_success', req);
        
        // Update known IPs
        await updateKnownIPs(req.user, req.ip);
        
        // Update last login time and IP
        req.user.lastLogin = new Date();
        req.user.lastLoginIP = req.ip;
        await req.user.save();

        // Create JWT token with short expiry and limited scope
        // (instead of passing the raw user ID)
        const jwt = require('jsonwebtoken');
        const token = jwt.sign(
            { 
                userId: req.user.id,
                role: req.user.role,
                scope: 'app_access'
            }, 
            process.env.JWT_SECRET || 'default-jwt-secret',
            { expiresIn: '1h' } // Short expiry for security
        );
        
        // Redirect to desktop app with token
        res.redirect(`myapp://auth-callback?token=${token}`);
    }
);

// Authentication middleware
const requireAuth = (req, res, next) => {
    if (!req.isAuthenticated()) {
        return res.status(401).json({ error: 'Not authenticated' });
    }
    next();
};

// Admin-only middleware
const requireAdmin = (req, res, next) => {
    if (!req.isAuthenticated() || req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Access denied' });
    }
    next();
};

// Rate limiting middleware
const apiRateLimit = async (req, res, next) => {
    try {
        // Skip for admin users
        if (req.user.role === 'admin') return next();
        
        // Check subscription status
        if (req.user.subscription.status !== 'active') {
            return res.status(403).json({ error: 'Inactive subscription' });
        }
        
        // Check usage limits
        const exceededLimit = await req.user.hasExceededUsageLimit();
        if (exceededLimit) {
            return res.status(429).json({ 
                error: 'Usage limit exceeded', 
                subscription: req.user.subscription.plan,
                usage: req.user.usage
            });
        }
        next();
    } catch (err) {
        next(err);
    }
};

// Setup Google AI
const setupGeminiAI = () => {
    try {
        const apiKey = process.env.GEMINI_API_KEY;
        return new GoogleGenerativeAI(apiKey);
    } catch (error) {
        console.error('Error initializing Gemini AI:', error);
        return null;
    }
};
const genAI = setupGeminiAI();

// API endpoints
app.get('/api/user', requireAuth, (req, res) => {
    // Return user data without sensitive info
    const { _id, name, email, subscription, usage, profilePicture } = req.user;
    res.json({ 
        user: { _id, name, email, subscription, usage, profilePicture } 
    });
});

app.get('/api/subscription', requireAuth, async (req, res) => {
    try {
        const plan = await SubscriptionPlan.findOne({ name: req.user.subscription.plan });
        res.json({ 
            subscription: req.user.subscription,
            plan: plan || { name: 'free', usageLimit: 100, features: ['Basic Access'] },
            usage: req.user.usage
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error', details: err.message });
    }
});

app.get('/api/subscription/plans', async (req, res) => {
    try {
        const plans = await SubscriptionPlan.find().select('-__v');
        res.json({ plans });
    } catch (err) {
        res.status(500).json({ error: 'Server error', details: err.message });
    }
});

app.post('/api/usage', requireAuth, async (req, res) => {
    try {
        const usage = await req.user.incrementUsage(req.body.amount || 1);
        res.json({ usage });
    } catch (err) {
        res.status(500).json({ error: 'Server error', details: err.message });
    }
});

// Stripe payment endpoint (placeholder - will be replaced with your preferred payment gateway)
app.post('/api/create-checkout-session', requireAuth, async (req, res) => {
    // Implement payment gateway checkout session creation here
    res.json({ url: 'https://payment-gateway.com/pay' });
});

// Proxy Gemini API requests
app.post('/api/ai', requireAuth, apiRateLimit, async (req, res) => {
    try {
        if (!genAI) {
            return res.status(500).json({ error: 'AI service not available' });
        }
        
        const { prompt, model = 'gemini-pro', temperature = 0.7 } = req.body;
        
        if (!prompt) {
            return res.status(400).json({ error: 'Prompt is required' });
        }
        
        // Setup Gemini model
        const geminiModel = genAI.getGenerativeModel({ model });
        
        // Get response from Gemini
        const result = await geminiModel.generateContent({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature }
        });
        
        // Increment usage after successful API call
        await req.user.incrementUsage();
        
        // Return the response
        const response = result.response;
        res.json({ 
            result: response.text(),
            usage: req.user.usage
        });
    } catch (err) {
        console.error('AI API error:', err);
        res.status(500).json({ error: 'AI service error', details: err.message });
    }
});

// Initialize sample subscription plans
const initializeSubscriptionPlans = async () => {
    try {
        const count = await SubscriptionPlan.countDocuments();
        if (count === 0) {
            console.log('Creating default subscription plans...');
            await SubscriptionPlan.create([
                {
                    name: 'free',
                    price: 0,
                    usageLimit: 100,
                    features: ['Basic Access', 'Limited API Calls']
                },
                {
                    name: 'basic',
                    price: 9.99,
                    usageLimit: 1000,
                    features: ['Standard Access', 'Priority Support', 'More API Calls']
                },
                {
                    name: 'premium',
                    price: 29.99,
                    usageLimit: 5000,
                    features: ['Full Access', 'Premium Support', 'Unlimited API Calls']
                }
            ]);
            console.log('Default subscription plans created');
        }
    } catch (err) {
        console.error('Error initializing subscription plans:', err);
    }
};

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ 
        error: 'Server error', 
        message: process.env.NODE_ENV === 'production' ? 'An unexpected error occurred' : err.message
    });
});

// Security headers
app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-XSS-Protection', '1; mode=block');
    next();
});


const http = require('http');
const server = http.createServer(app);
// Attach WebSocket server
require('./websocket')(server);

const PORT = process.env.PORT || 5000;
server.listen(PORT, async () => {
    console.log(`Backend running on port ${PORT}`);
    // Initialize default subscription plans
    await initializeSubscriptionPlans();
});
