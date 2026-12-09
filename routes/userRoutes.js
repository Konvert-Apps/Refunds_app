const express = require('express');
const userController = require('./../controllers/userController');
const authController = require('./../controllers/authController');

const router = express.Router();

router.post('/login', authController.login);
router.get('/logout', authController.logout);
router.post('/forgotPassword', authController.forgotPassword);
router.patch('/resetPassword/:token', authController.resetPasssword);
router.post('/refresh', authController.refresh);

// Protect all routes after this middleware
router.use(authController.protect);

router.patch('/updateMyPassword', authController.updatePassword);

router.get('/me', userController.me);
router.patch(
  '/updateMe',
  userController.updateMe,
);
router.delete('/deleteMe', userController.deleteMe);

// User management. Which roles may do what, and for which store, is enforced
// in userController (assignable roles, store scoping) on top of this check.
const manageUsers = authController.requireCapability('manageUsers');

router
  .route('/')
  .get(manageUsers, userController.getAllUsers)
  .post(manageUsers, userController.createUser);

router
  .route('/:id')
  .get(manageUsers, userController.getUser)
  .patch(manageUsers, userController.updateUser)
  .delete(manageUsers, userController.deleteUser);

module.exports = router;
