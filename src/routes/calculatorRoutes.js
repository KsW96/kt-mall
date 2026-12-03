const express = require('express');
const router = express.Router();
const calculatorController = require('../controllers/calculatorController');

router.get('/calculator', calculatorController.getCalculatorPage);

module.exports = router;
