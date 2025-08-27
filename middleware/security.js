const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');
const { body, validationResult } = require('express-validator');
const helmet = require('helmet');
const winston = require('winston');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcrypt');
const crypto = require('crypto');

// Configure Winston logger
const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
    ),
    defaultMeta: { service: 'user-service' },
    transports: [
        new winston.transports.File({ filename: 'error.log', level: 'error' }),
        new winston.transports.File({ filename: 'combined.log' }),
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple()
            ),
        })
    ],
});

// Rate limiting middleware
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many requests from this IP, please try again later',
    handler: (req, res, next, options) => {
        logger.warn(`Rate limit exceeded for IP: ${req.ip}`);
        res.status(options.statusCode).json({ 
            error: options.message,
            retryAfter: Math.ceil(options.windowMs / 1000 / 60) + ' minutes'
        });
    }
});

// Login rate limiting (stricter)
const loginLimiter = rateLimit({
    windowMs: 30 * 60 * 1000, // 30 minutes
    max: 5, // 5 failed attempts
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: 'Too many login attempts, please try again later',
});

// CSRF protection middleware
// Generate CSRF tokens using crypto instead of deprecated csurf
const generateCsrfToken = () => crypto.randomBytes(16).toString('hex');

// Configure security middleware

// MongoDB sanitization middleware
const sanitizeMongo = mongoSanitize();

// Security best practices middleware
const configureSecurity = (app) => {
    // Parse cookies for CSRF
    app.use(cookieParser());
    
    // Prevent NoSQL injection
    app.use(sanitizeMongo);
    
    // Enhanced Helmet configuration
    app.use(
        helmet({
            contentSecurityPolicy: {
                directives: {
                    defaultSrc: ["'self'"],
                    scriptSrc: ["'self'", "'unsafe-inline'"],
                    styleSrc: ["'self'", "'unsafe-inline'"],
                    imgSrc: ["'self'", "data:", "*.googleusercontent.com"],
                    connectSrc: ["'self'", "https://*.googleapis.com"],
                    frameSrc: ["'none'"],
                    objectSrc: ["'none'"],
                    upgradeInsecureRequests: [],
                },
            },
            hsts: {
                maxAge: 31536000, // 1 year
                includeSubDomains: true,
                preload: true,
            },
            referrerPolicy: { policy: 'same-origin' }
        })
    );
    
    // Apply general API rate limiting
    app.use('/api/', apiLimiter);
    
    // Apply stricter rate limiting to auth endpoints
    app.use('/auth/google', loginLimiter);
    
    // Apply CSRF protection to all POST, PUT, DELETE endpoints
    // except for OAuth callbacks and webhooks that need to be CSRF-exempt
    app.use((req, res, next) => {
        const path = req.path;
        // Skip CSRF for these paths and GET requests
        if (
            path.includes('/auth/google/callback') || 
            path.includes('/webhooks/') ||
            req.method === 'GET'
        ) {
            next();
        } else {
            // For other routes requiring CSRF protection
            // Validate CSRF token
            const requestToken = req.body._csrf || req.headers['csrf-token'] || req.headers['x-csrf-token'];
            const sessionToken = req.session.csrfToken;
            
            if (!sessionToken || requestToken !== sessionToken) {
                logger.warn(`CSRF validation failed for IP: ${req.ip}, path: ${req.path}`);
                return res.status(403).json({ error: 'CSRF validation failed' });
            }
            
            next();
        }
    });
    
    // Add CSRF token to responses for GET requests
    app.use((req, res, next) => {
        if (req.method === 'GET' && !req.session.csrfToken) {
            req.session.csrfToken = generateCsrfToken();
        }
        // Make CSRF token available to templates/frontend
        res.locals.csrfToken = req.session.csrfToken;
        // Also set as a header for API responses
        res.setHeader('X-CSRF-Token', req.session.csrfToken || '');
        next();
    });
    
    // Security headers already set by Helmet
    
    // Log all requests
    app.use((req, res, next) => {
        logger.info(`${req.method} ${req.path} - ${req.ip}`);
        next();
    });
};

// Password hashing utility
const hashPassword = async (password) => {
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(password, salt);
};

// Password comparison utility
const comparePassword = async (password, hash) => {
    return bcrypt.compare(password, hash);
};

module.exports = {
    configureSecurity,
    logger,
    hashPassword,
    comparePassword,
    loginLimiter
};
