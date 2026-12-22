const AppError = require('../utils/appError');
const mongoose = require('mongoose');
const User = require('./../models/userModel');
const Tenant = require('../models/tenantModel');
const catchAsync = require('./../utils/catchAsync');
const factory = require('./handlerFactory');
const { logUserAudit } = require('../utils/logUserAudit');
const APIFeatures = require('../utils/apiFeatures');
const {
  ALL_ROLES,
  permissionsFor,
  isStoreLocked,
  isStoreless,
  isLegacyRole,
  assignableRolesFor,
  canManageTarget,
} = require('../utils/roles');

const filterObj = (obj, ...allowedFields) => {
  const newObj = {};
  Object.keys(obj).forEach((el) => {
    if (allowedFields.includes(el)) {
      newObj[el] = obj[el];
    }
  });
  return newObj;
};

exports.getMe = (req, res, next) => {
  req.params.id = req.user.id;
  next();
};

// GET /users/me: the signed-in user plus what their role may do, so the UI
// never has to re-implement the role table.
exports.me = (req, res) => {
  const plain = typeof req.user.toJSON === 'function' ? req.user.toJSON() : req.user;
  res.status(200).json({
    status: 'success',
    data: { data: { ...plain, permissions: permissionsFor(req.user.role) } },
  });
};

// ---------- role / store guards shared by the handlers below ----------
const idOf = (value) => String(value?._id || value || '');

// Store the actor is locked to, or null for roles that can see every store.
const actorStoreId = (actor) => (isStoreLocked(actor?.role) ? idOf(actor.storeId || actor.tenantId) : null);

// Loads a user the actor is allowed to touch, or returns an AppError.
async function loadManagedUser(actor, id, select) {
  if (!mongoose.Types.ObjectId.isValid(String(id))) return { error: new AppError('No user found with that ID', 404) };
  const target = await User.findById(id, null, { includeInactive: true }).select(select || '');
  if (!target) return { error: new AppError('No user found with that ID', 404) };

  const lockedTo = actorStoreId(actor);
  if (lockedTo !== null) {
    // 404, not 403: do not confirm that users of other stores exist.
    if (!lockedTo || idOf(target.storeId) !== lockedTo) {
      return { error: new AppError('No user found with that ID', 404) };
    }
  }
  if (!canManageTarget(actor.role, target.role)) {
    return { error: new AppError('You do not have permission to manage this user', 403) };
  }
  return { target };
}

exports.updateMe = catchAsync(async (req, res, next) => {
  //1) Create error if user posts password data
  if (req.body.password || req.body.passwordConfirm) {
    return next(
      new AppError(
        'This route is not for password updates! Please use another route',
        400,
      ),
    );
  }

  //2) filtered out unwanted field names that are not allowed to be updated
  const filteredBody = filterObj(req.body, 'name', 'email');
  if (req.file) filteredBody.photo = req.file.filename;

  //3) update user document
  const updatedUser = await User.findByIdAndUpdate(req.user.id, filteredBody, {
    new: true,
    runValidators: true,
  });

  res.status(200).json({
    status: 'success',
    data: {
      user: updatedUser,
    },
  });
});

exports.deleteMe = catchAsync(async (req, res, next) => {
  const user = await User.findByIdAndUpdate(req.user.id, { isActive: false }, { new: true });

  logUserAudit({
    action: 'USER_DELETED',
    actorId: req.user._id,
    targetUser: user,
    tenantId: user.storeId || null,
    req,
    meta: { reason: 'self_delete' },
  });

  res.status(204).json({
    status: 'success',
    data: null,
  });
});

exports.createUser = catchAsync(async (req, res, next) => {
  const { name, email, phone, storeId, role, password, passwordConfirm } = req.body || {};

  if (!name || !email || !password || !passwordConfirm) {
    return next(new AppError('name, email, password, passwordConfirm are required', 400));
  }

  const requester = req.user;
  const targetRole = role || 'brand_viewer';

  // Only the current roles can be given out, and only those this actor may create.
  if (!assignableRolesFor(requester?.role).includes(targetRole)) {
    return next(
      new AppError(
        isLegacyRole(targetRole)
          ? `The role "${targetRole}" is deprecated and can no longer be assigned`
          : `You are not allowed to create users with the role "${targetRole}"`,
        403
      )
    );
  }

  // Store-locked actors can only create users inside their own store.
  const lockedTo = actorStoreId(requester);
  if (isStoreLocked(requester?.role) && !lockedTo) {
    return next(new AppError('Your account is not assigned to a tenant', 403));
  }
  if (!isStoreless(targetRole)) {
    const tenantForUser = lockedTo || storeId;
    if (!tenantForUser) {
      return next(new AppError('storeId is required for this role', 400));
    }
    req.body.storeId = tenantForUser; // forced to the actor's own store when locked
  }

  // ---------- RESURRECT (undelete) if a soft-deleted user with same email exists ----------
  // We only allow resurrect if there is exactly one user with this email and isActive:false
  // If an active user exists, we block to preserve uniqueness.
  const existing = await User.findOne({ email }, null, { includeInactive: true }).select('+isActive +password');

  if (existing && existing.isActive) {
    // isActive user already exists with this email
    return next(new AppError('Email already in use', 400));
  }

  if (existing && existing.isActive === false) {
    // A store-locked actor must not take over an account that belongs elsewhere.
    if (lockedTo && existing.storeId && idOf(existing.storeId) !== lockedTo) {
      return next(new AppError('Email already in use', 400));
    }
    // "Undelete" the user: reactivate and refresh credentials/fields
    existing.name = name ?? existing.name;
    existing.phone = phone ?? existing.phone;
    existing.role = targetRole ?? existing.role;

    // storeless roles keep no storeId
    if (isStoreless(targetRole)) {
      existing.storeId = undefined;
    } else {
      existing.storeId = req.body.storeId || existing.storeId;
    }

    existing.isActive = true;
    existing.password = password;
    existing.passwordConfirm = passwordConfirm;

    // Save triggers validators & hashing middleware
    const resurrected = await existing.save();

    // (Optional, but recommended): revoke any old refresh tokens/sessions for this user here.

    await logUserAudit({
      action: 'USER_RESTORED',
      actorId: req.user._id,
      targetUser: resurrected,
      tenantId: resurrected.storeId || null,
      req,
      meta: { reason: 'soft_deleted_account_reactivated' }
    });

    resurrected.password = undefined;
    return res.status(200).json({
      status: 'success',
      data: { user: resurrected },
    });
  }

  // ---------- No existing user — create new ----------
  const user = await User.create({
    name,
    email,
    phone,
    storeId: isStoreless(targetRole) ? undefined : req.body.storeId,
    role: targetRole,
    password,
    passwordConfirm,
  });

  await logUserAudit({
    action: 'USER_CREATED',
    actorId: req.user._id,
    targetUser: user,
    tenantId: user.storeId || null,
    req,
  });

  user.password = undefined;
  return res.status(201).json({
    status: 'success',
    data: { user },
  });
});

// GET /users/me goes through here too (getMe sets params.id), so it only
// enforces scoping when someone else's id is requested.
exports.getUser = catchAsync(async (req, res, next) => {
  const isSelf = String(req.params.id) === String(req.user?._id);
  if (!isSelf) {
    const { error } = await loadManagedUser(req.user, req.params.id);
    if (error) return next(error);
  }
  const doc = await User.findById(req.params.id);
  if (!doc) return next(new AppError('No user found with that ID', 404));
  res.json({ status: 'success', data: { data: doc } });
});

// List users with role-based scoping:
// - store-locked roles (brand_*, legacy super_admin): scoped to their own storeId
// - global_admin, platform_admin, user_admin: unscoped (can see all)
exports.getAllUsers = catchAsync(async (req, res, next) => {
  const role = req.user?.role;
  let match = {};
  const status = String(req.query?.status || '').toLowerCase(); // 'active' | 'inactive' | ''
  const requestedRole = String(req.query?.role || '').toLowerCase();
  const requestedStoreId = String(req.query?.storeId || '');
  const search = String(req.query?.search || '').trim();
  if (isStoreLocked(role)) {
    const tenantId = req.user?.storeId || req.user?.tenantId || null;
    if (!tenantId) {
      return next(new AppError('Your account is not assigned to a tenant', 403));
    }
    // Ensure valid ObjectId casting for aggregation match
    const tid = mongoose.Types.ObjectId.isValid(String(tenantId))
      ? new mongoose.Types.ObjectId(String(tenantId))
      : null;
    if (!tid) {
      return next(new AppError('Invalid tenant id on your account', 403));
    }
    match = { storeId: tid };
  }

  const limit = Math.max(1, Math.min(2000, parseInt(req.query?.limit) || 1000));

  const pipeline = [];
  if (Object.keys(match).length) pipeline.push({ $match: match });
  if (status === 'inactive') {
    pipeline.push({ $match: { isActive: false } });
  } else if (status === 'active') {
    pipeline.push({ $match: { $or: [ { isActive: { $exists: false } }, { isActive: { $ne: false } } ] } });
  }
  if (ALL_ROLES.includes(requestedRole)) {
    pipeline.push({ $match: { role: requestedRole } });
  }
  if (requestedStoreId) {
    if (!mongoose.Types.ObjectId.isValid(requestedStoreId)) {
      return res.status(200).json({ status: 'success', results: 0, data: { data: [] } });
    }
    pipeline.push({ $match: { storeId: new mongoose.Types.ObjectId(requestedStoreId) } });
  }
  if (search) {
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchPattern = new RegExp(escapedSearch, 'i');
    pipeline.push({ $match: { $or: [{ name: searchPattern }, { email: searchPattern }] } });
  }
  // Sort newest first by createdAt if present, else by _id
  pipeline.push({ $sort: { createdAt: -1, _id: -1 } });
  pipeline.push(
    { $project: {
        _id: 1,
        name: 1,
        email: 1,
        phone: 1,
        role: 1,
        isActive: 1,
        createdAt: 1,
        storeId: 1,
      }
    },
    { $limit: limit }
  );

  // Tenants live in another database (arch-auth), so resolve names here instead of $lookup.
  const users = await User.aggregate(pipeline);
  const storeNames = await Tenant.namesByIds(users.map((u) => u.storeId));
  const doc = users.map((user) => ({
    ...user,
    storeId: user.storeId
      ? { _id: user.storeId, name: storeNames.get(String(user.storeId))?.name }
      : user.storeId,
    canEdit: canManageTarget(role, user.role),
  }));
  res.status(200).json({ status: 'success', results: doc.length, data: { data: doc } });
});

// Custom update to allow reactivating soft-deleted users and log audit entries
exports.updateUser = catchAsync(async (req, res, next) => {
  const id = req.params.id;
  // Fetch including inactive so we can reactivate; refuses other stores' users
  const { target: existing, error } = await loadManagedUser(req.user, id);
  if (error) return next(error);

  const requester = req.user;
  const isSelf = String(existing._id) === String(requester._id);

  // Role changes: only to a role this actor may assign, never on yourself.
  if (Object.prototype.hasOwnProperty.call(req.body, 'role') && req.body.role !== existing.role) {
    if (isSelf) return next(new AppError('You cannot change your own role', 403));
    if (!assignableRolesFor(requester.role).includes(req.body.role)) {
      return next(new AppError(`You are not allowed to assign the role "${req.body.role}"`, 403));
    }
  }
  // Store-locked actors cannot move users to another store.
  if (
    Object.prototype.hasOwnProperty.call(req.body, 'storeId') &&
    actorStoreId(requester) !== null &&
    idOf(req.body.storeId) !== idOf(existing.storeId)
  ) {
    return next(new AppError('You cannot move users to another store', 403));
  }
  if (isSelf && req.body.isActive === false) {
    return next(new AppError('You cannot deactivate your own account here', 403));
  }

  const nextRole = req.body.role ?? existing.role;
  if (!isStoreless(nextRole) && Object.prototype.hasOwnProperty.call(req.body, 'storeId')) {
    const storeId = idOf(req.body.storeId);
    if (
      storeId !== idOf(existing.storeId) &&
      (!mongoose.Types.ObjectId.isValid(storeId) || !(await Tenant.exists({ _id: storeId })))
    ) {
      return next(new AppError('Select a valid shop for this user', 400));
    }
  }

  const wasActive = existing.isActive !== false; // treat undefined as active

  // Only allow certain fields to be updated via this endpoint
  const allowed = ['name', 'email', 'phone', 'role', 'storeId', 'isActive'];
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(req.body, key)) {
      existing[key] = req.body[key];
    }
  }
  // Storeless roles carry no store.
  if (isStoreless(existing.role)) existing.storeId = undefined;

  // Prevent password updates here
  if (req.body.password || req.body.passwordConfirm) {
    return next(new AppError('Use the appropriate password update route', 400));
  }

  const updated = await existing.save();

  // If transitioned from inactive -> active, log USER_RESTORED
  const isNowActive = updated.isActive !== false;
  if (!wasActive && isNowActive) {
    await logUserAudit({
      action: 'USER_RESTORED',
      actorId: req.user._id,
      targetUser: updated,
      tenantId: updated.storeId || null,
      req,
      meta: { reason: 'reactivated_by_admin' }
    });
  }

  updated.password = undefined;
  res.status(200).json({
    status: 'success',
    data: { data: updated },
  });
});
exports.deleteUser = async (req, res, next) => {
  try {
    const permanent = String(req.query?.permanent || '').toLowerCase() === 'true';
    const requesterRole = req.user?.role;

    // Refuses other stores' users and roles this actor may not manage
    const { error: scopeError } = await loadManagedUser(req.user, req.params.id);
    if (scopeError) return next(scopeError);
    if (String(req.params.id) === String(req.user._id)) {
      return next(new AppError('You cannot delete your own account here', 403));
    }

    if (permanent) {
      if (!['global_admin', 'platform_admin'].includes(requesterRole)) {
        return next(new AppError('Only a global admin can permanently delete users', 403));
      }
      const target = await User.findById(req.params.id, null, { includeInactive: true }).select('isActive role storeId');
      if (!target) return next(new AppError('No user found with that ID', 404));
      if (target.isActive !== false) {
        return next(new AppError('User must be inactive before permanent deletion', 400));
      }
      const delRes = await User.deleteOne({ _id: req.params.id });
      if (!delRes || delRes.deletedCount !== 1) {
        return next(new AppError('Permanent delete failed — user not found', 404));
      }
      await logUserAudit({
        action: 'USER_DELETED',
        actorId: req.user._id,
        targetUser: target,
        tenantId: target.storeId || null,
        req,
        meta: { reason: 'permanent_delete' }
      });
      return res.status(200).json({ status: 'success', deletedId: String(req.params.id), deletedCount: delRes.deletedCount });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { isActive: false },
      { new: true, runValidators: true }
    );

    if (!user) {
      return next(new AppError('No user found with that ID', 404));
    }

    logUserAudit({
      action: 'USER_DELETED',
      actorId: req.user._id,
      targetUser: user,
      tenantId: user.storeId || null,
      req,
    });

    res.status(204).json({
      status: 'success',
      data: null
    });
  } catch (err) {
    next(err);
  }
};
