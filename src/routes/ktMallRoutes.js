const express = require('express');
const router = express.Router();

const PHONE_CATALOG = {
  '아이폰 듀오': { name: '아이폰 듀오', discountPct: 18, retailPrice: 3170000, salePrice: 2600000 },
  '아이폰18 프로': { name: '아이폰18 프로', discountPct: 30, retailPrice: 1844000, salePrice: 1291000 },
  '아이폰18 프로맥스': { name: '아이폰18 프로맥스', discountPct: 16, retailPrice: 2022000, salePrice: 1699000 },
  '갤럭시 Z폴드8': { name: '갤럭시 Z폴드8', discountPct: 40, retailPrice: 2278100, salePrice: 1358100 },
  '갤럭시 Z폴드8 울트라': { name: '갤럭시 Z폴드8 울트라', discountPct: 31, retailPrice: 2546800, salePrice: 1757300 },
  '갤럭시 Z플립8': { name: '갤럭시 Z플립8', discountPct: 40, retailPrice: 1438000, salePrice: 863000 },
  '갤럭시 S26 울트라': { name: '갤럭시 S26 울트라', discountPct: 62, retailPrice: 2045000, salePrice: 777400 },
  '갤럭시 S26 플러스': { name: '갤럭시 S26 플러스', discountPct: 75, retailPrice: 1728000, salePrice: 432000 },
  '갤럭시 S26': { name: '갤럭시 S26', discountPct: 85, retailPrice: 1560000, salePrice: 234000 },
  '아이폰17': { name: '아이폰17', discountPct: 62, retailPrice: 1268000, salePrice: 482000 }
};

router.get('/kt-mall-new/mb', (req, res) => {
  res.render('ktMallNew');
});

router.get('/kt-mall-new/mb/phones', (req, res) => {
  res.render('ktMallPhones');
});

router.get('/kt-mall-new/mb/phone', (req, res) => {
  const modelKey = req.query.model ? String(req.query.model).trim() : '갤럭시 Z폴드8';
  const phone = PHONE_CATALOG[modelKey] || PHONE_CATALOG['갤럭시 Z폴드8'];
  res.render('ktMallPhoneDetail', { phone });
});

router.get('/kt-mall-new/mb/apply', (req, res) => {
  const modelKey = req.query.model ? String(req.query.model).trim() : '갤럭시 Z폴드8';
  const phone = PHONE_CATALOG[modelKey] || PHONE_CATALOG['갤럭시 Z폴드8'];
  res.render('ktMallApplyStep1', { phone });
});

router.get('/kt-mall-new/mb/apply/step1', (req, res) => {
  const modelKey = req.query.model ? String(req.query.model).trim() : '갤럭시 Z폴드8';
  const phone = PHONE_CATALOG[modelKey] || PHONE_CATALOG['갤럭시 Z폴드8'];
  res.render('ktMallApplyStep1', { phone });
});

router.get('/kt-mall-new/mb/apply/step2', (req, res) => {
  const modelKey = req.query.model ? String(req.query.model).trim() : '갤럭시 Z폴드8';
  const phone = PHONE_CATALOG[modelKey] || PHONE_CATALOG['갤럭시 Z폴드8'];
  res.render('ktMallApplyStep2', { phone });
});

router.get('/kt-mall-new/mb/apply/step3', (req, res) => {
  const modelKey = req.query.model ? String(req.query.model).trim() : '갤럭시 Z폴드8';
  const phone = PHONE_CATALOG[modelKey] || PHONE_CATALOG['갤럭시 Z폴드8'];
  const applicantName = req.query.name ? String(req.query.name).trim() : '';
  const applicantPhone = req.query.phone ? String(req.query.phone).trim() : '';
  res.render('ktMallApplyStep3', { phone, applicantName, applicantPhone });
});

router.get('/kt-mall-new', (req, res) => {
  res.redirect('/kt-mall-new/mb');
});

module.exports = router;
