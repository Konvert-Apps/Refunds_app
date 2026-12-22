const assert = require('node:assert/strict');
const test = require('node:test');
const { Types } = require('mongoose');
const User = require('../models/userModel');

function existingUser() {
  return User.hydrate({
    _id: new Types.ObjectId(),
    name: 'Existing user',
    email: 'agent@example.com',
    role: 'refund_agent',
    storeId: new Types.ObjectId(),
  }, { password: 0 });
}

test('an existing user can update their profile without password confirmation', async () => {
  const user = existingUser();
  user.name = 'Updated user';
  user.phone = '5550100';
  await user.validate();
});

test('an existing user still needs matching confirmation when changing their password', async () => {
  const user = existingUser();
  user.password = 'new-password';
  await assert.rejects(user.validate(), /Please confirm your password/);
  user.passwordConfirm = 'wrong-password';
  await assert.rejects(user.validate(), /Passwords are not the same/);
  user.passwordConfirm = user.password;
  await user.validate();
});
