import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { GoOnBoarding } from "../models/GoOnBoarding.model.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import getDataUri from "../utils/datauri.js";
import cloudinary from "../utils/cloudinary.js";
import sendMail from "../middlewares/mail.js";
import { otpTemplate } from "../emailTemplates/otpTemplate.js";
import { sendEmail, emailConfigured } from "../utils/mailer.js";
import { createWithEmpId } from "../utils/empId.js";
import { issueSetPasswordLink, userForSetPasswordToken, passwordOk, PASSWORD_RULE } from "../utils/passwordLink.js";
import { setPasswordTemplate } from "../emailTemplates/setPasswordTemplate.js";
import { clearActiveCache } from "../middlewares/isAuthentications.js";
import { salonMode, salonLoginCheck, recordFailedLogin } from "../utils/salonGuard.js";

// controllers/user.controllers.js - Update register function

/* POST /user/register (admins only) - create a login.
   Body: fullname, email, phoneNumber, designation, and either
   - onboardingId: use the password the joiner chose at signup (stored only as a hash), or
   - password: a password HR sets, or nothing: a random one-time password is generated and returned once. */
export const register = async (req, res) => {
  try {
    const { fullname, email, phoneNumber, password, designation, onboardingId } = req.body;

    if (!fullname || !email || !phoneNumber) {
      return res.status(400).json({ message: "Name, email and phone number are required", success: false });
    }
    if (await User.findOne({ email })) {
      return res.status(400).json({ message: "User already exist with this email.", success: false });
    }

    let hashedPassword, generatedPassword;
    if (onboardingId && mongoose.Types.ObjectId.isValid(onboardingId)) {
      const ob = await GoOnBoarding.findById(onboardingId).select("signupCredentials").lean();
      hashedPassword = ob?.signupCredentials?.passwordHash;
    }
    if (!hashedPassword) {
      if (password && String(password).length < 8) return res.status(400).json({ message: "Password must be at least 8 characters", success: false });
      generatedPassword = password ? undefined : crypto.randomBytes(9).toString("base64url");
      hashedPassword = await bcrypt.hash(String(password || generatedPassword), 10);
    }

    // A password HR typed or generated is known to someone else: the person picks their own at first login
    const userData = { fullname, email, phoneNumber, password: hashedPassword, designation: designation || "", role: "employee", mustChangePassword: !!(password || generatedPassword) };

    if (req.file) {
      const fileuri = getDataUri(req.file);
      const cloudResponse = await cloudinary.uploader.upload(fileuri.content);
      userData.profile = { profilePhoto: cloudResponse.secure_url };
    }

    await createWithEmpId(userData);
    return res.status(200).json({
      message: "Account created successfully.",
      success: true,
      // shown to the admin once, so they can pass it on (the person can also use Forgot password)
      ...(generatedPassword && { temporaryPassword: generatedPassword }),
      usedSignupPassword: !generatedPassword && !password,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ message: "Internal server error", success: false });
  }
};
export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message: "Something is missing",
        success: false,
      });
    }

    // The login box takes an email or a username
    const id = String(email).trim();
    const user = await User.findOne(id.includes("@") ? { email: id } : { username: id.toLowerCase() });
    if (!user) {
      return res.status(400).json({
        message: "Incorrect email/username or password.",
        success: false,
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({ message: "This account has been deactivated. Please contact HR.", success: false });
    }
    const isPasswordMatch = await bcrypt.compare(password, user.password);

    if (!isPasswordMatch) {
      recordFailedLogin(req, user);
      return res.status(400).json({
        message: "Incorrect email/username or password.",
        success: false,
      });
    }

    // Check role
    // if (role !== user.role) {
    //   return res.status(400).json({
    //     message: "Account doesn't exist with current role.",
    //     success: false,
    //   });
    // }

    // Salon copies: device approval, one session for admins/staff, login log
    let sid;
    if (salonMode()) {
      const guard = await salonLoginCheck(req, user);
      if (guard.status) return res.status(guard.status).json({ success: false, code: guard.code, message: guard.message });
      sid = guard.sid;
    }
    const tokenData = { userId: user._id, role: user.role, ...(sid && { sid }) };

    const token = jwt.sign(tokenData, process.env.SECRET_KEY);

    const userResponse = {
      _id: user._id,
      fullname: user.fullname,
      email: user.email,
      phoneNumber: user.phoneNumber,
      profile: user.profile,
      role: user.role,
      empId: user.empId,
      teams: user.teams || [],
      isTeamLead: (user.teams || []).some((t) => t.isLead),
      mustChangePassword: !!user.mustChangePassword,
      token,
    };

    return res
      .status(200)
      .cookie("token", token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "None",
      })
      .json({
        message: `Welcome Back ${user.fullname}`,
        user: userResponse,
        token,
        success: true,
      });
  } catch (error) {
    console.log(error);
    res.status(500).json({ message: "Internal Server Error", success: false });
  }
};

export const logout = async (req, res) => {
  try {
    return res.status(200).cookie("token", "", { maxAge: 0 }).json({
      message: "logout successfully",
      success: true,
    });
  } catch (error) {
    console.log(error);
  }
};

export const updateProfile = async (req, res) => {
  try {
    const { fullname, email, phoneNumber } = req.body;

    const file = req.file;
    const fileuri = getDataUri(file);
    const cloudResponse = await cloudinary.uploader.upload(fileuri.content);

    let skillsArray = skills ? skills.split(",") : [];

    const userId = req.id;
    let user = await User.findById(userId);

    if (!user) {
      return res.status(400).json({
        message: "User not Found",
        success: false,
      });
    }

    // updating data
    if (fullname) user.fullname = fullname;
    if (email) user.email = email;
    if (phoneNumber) user.phoneNumber = phoneNumber;

    //resume will come over here
    if (cloudResponse) {
      user.profile.resume = cloudResponse.secure_url; // save the cloudaniry url
      user.profile.resumeOriginalName = file.originalname; // save the orginal file name
    }

    await user.save();

    user = {
      _id: user._id,
      fullname: user.fullname,
      email: user.email,
      phoneNumber: user.phoneNumber,
      profile: user.profile,
    };

    return res.status(200).json({
      message: "profile is updated succesfully.",
      success: true,
    });
  } catch (error) {
    console.log(error);
  }
};

// Get all users (admin only)
export const getAllUsers = async (req, res) => {
  try {
    const users = await User.find().select("-password -setPasswordTokenHash -resetOtp").sort({ createdAt: -1 });
    res.status(200).json({ success: true, users });
  } catch (err) {
    res.status(500).json({ success: false, message: "Error fetching users" });
  }
};

// Update user (admin only)
export const updateUserByAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const { fullname, email, phoneNumber, role, mustChangePassword } = req.body;
    const user = await User.findByIdAndUpdate(
      id,
      { fullname, email, phoneNumber, role, ...(mustChangePassword !== undefined && { mustChangePassword: !!mustChangePassword }) },
      { new: true }
    ).select("-password -setPasswordTokenHash -resetOtp");
    if (user && mustChangePassword !== undefined) clearActiveCache(id);
    if (!user)
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    res.status(200).json({ success: true, user });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to update user" });
  }
};

// Delete user (admin only)
export const deleteUserByAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findByIdAndDelete(id);
    if (!user)
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    res
      .status(200)
      .json({ success: true, message: "User deleted successfully" });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to delete user" });
  }
};

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RESET_GENERIC = "If that email is registered, we've sent a 6-digit code to it.";
const OTP_INVALID = "Invalid or expired code. Request a new one if needed.";
const hashOtp = (email, otp) => crypto.createHash("sha256").update(`${String(email).toLowerCase()}|${otp}|${process.env.SECRET_KEY || ""}`).digest("hex");
const findByEmail = (email) => User.findOne({ email: String(email || "").trim() });

// Checks the code for a user; counts wrong tries and locks the code after OTP_MAX_ATTEMPTS.
const checkOtp = async (user, email, otp) => {
  if (!user || !user.resetOtp || !user.resetOtpExpiry || user.resetOtpExpiry < Date.now()) return false;
  if ((user.resetOtpAttempts || 0) >= OTP_MAX_ATTEMPTS) return false;
  const given = Buffer.from(hashOtp(email, String(otp || "").trim()));
  const stored = Buffer.from(user.resetOtp);
  const ok = given.length === stored.length && crypto.timingSafeEqual(given, stored);
  if (!ok) {
    user.resetOtpAttempts = (user.resetOtpAttempts || 0) + 1;
    if (user.resetOtpAttempts >= OTP_MAX_ATTEMPTS) {
      user.resetOtp = undefined;
      user.resetOtpExpiry = undefined;
    }
    await user.save();
  }
  return ok;
};

// Same reply whether or not the email exists, so this can't be used to discover accounts.
export const sendOtp = async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim();
    if (!email) return res.status(400).json({ success: false, message: "Email is required" });
    const user = await findByEmail(email);
    if (user && user.isActive !== false) {
      const otp = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      user.resetOtp = hashOtp(email, otp);
      user.resetOtpExpiry = Date.now() + OTP_TTL_MS;
      user.resetOtpAttempts = 0;
      await user.save();
      try {
        await sendEmail({ to: user.email, subject: "Your password reset code", html: otpTemplate(otp) });
      } catch (mailErr) {
        console.error("OTP email failed:", mailErr.message);
        return res.status(502).json({ success: false, message: "We couldn't send the email right now. Please try again shortly." });
      }
    }
    res.status(200).json({ success: true, message: RESET_GENERIC });
  } catch (error) {
    console.log(error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const verifyOtp = async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    const user = await findByEmail(email);
    if (!(await checkOtp(user, String(email || "").trim(), otp))) return res.status(400).json({ success: false, message: OTP_INVALID });
    res.status(200).json({ success: true, message: "Code verified. Choose a new password." });
  } catch (error) {
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// Requires the emailed code again: the password only changes with a valid, unexpired, unused code.
export const resetPassword = async (req, res) => {
  try {
    const { email, otp, password } = req.body || {};
    if (!password || String(password).length < 8) return res.status(400).json({ success: false, message: "Password must be at least 8 characters" });
    const user = await findByEmail(email);
    if (!(await checkOtp(user, String(email || "").trim(), otp))) return res.status(400).json({ success: false, message: OTP_INVALID });

    user.password = await bcrypt.hash(String(password), 10);
    user.resetOtp = undefined;
    user.resetOtpExpiry = undefined;
    user.resetOtpAttempts = 0;
    await user.save();

    res.status(200).json({ success: true, message: "Password reset successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET /user/set-password/:token - whose link this is (so the page can greet them), or 400 when it no longer works
export const checkSetPasswordLink = async (req, res) => {
  const user = await userForSetPasswordToken(req.params.token);
  if (!user) return res.status(400).json({ success: false, message: "This link has expired or was already used. Use \"Forgot password?\" or ask HR for a new one." });
  res.json({ success: true, fullname: user.fullname, email: user.email });
};

// POST /user/set-password { token, password } - choose a password with a one-time link
export const setPasswordWithLink = async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (!passwordOk(password)) return res.status(400).json({ success: false, message: PASSWORD_RULE });
    const user = await userForSetPasswordToken(token);
    if (!user) return res.status(400).json({ success: false, message: "This link has expired or was already used. Use \"Forgot password?\" or ask HR for a new one." });
    user.password = await bcrypt.hash(password, 10);
    user.mustChangePassword = false;
    user.setPasswordTokenHash = undefined;
    user.setPasswordExpiry = undefined;
    await user.save();
    clearActiveCache(user._id);
    res.json({ success: true, message: "Password set. You can log in now.", email: user.email });
  } catch (err) {
    res.status(500).json({ success: false, message: "Could not set the password" });
  }
};

// POST /user/change-password { currentPassword, newPassword } - signed in; also how a forced change is done
export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!passwordOk(newPassword)) return res.status(400).json({ success: false, message: PASSWORD_RULE });
    const user = await User.findById(req.id);
    if (!user || !(await bcrypt.compare(String(currentPassword || ""), user.password))) {
      return res.status(400).json({ success: false, message: "Your current password is not right" });
    }
    if (await bcrypt.compare(newPassword, user.password)) return res.status(400).json({ success: false, message: "Choose a password different from the current one" });
    user.password = await bcrypt.hash(newPassword, 10);
    user.mustChangePassword = false;
    await user.save();
    clearActiveCache(user._id);
    res.json({ success: true, message: "Password changed" });
  } catch (err) {
    res.status(500).json({ success: false, message: "Could not change the password" });
  }
};

// POST /user/admin/users/:id/password-link (admins) - email the person a fresh "set your password" link.
// The link is also returned so HR can pass it on another way when email isn't set up.
export const sendPasswordLink = async (req, res) => {
  try {
    const user = mongoose.Types.ObjectId.isValid(req.params.id) && (await User.findById(req.params.id).select("fullname email empId isActive"));
    if (!user) return res.status(404).json({ success: false, message: "User not found" });
    if (user.isActive === false) return res.status(400).json({ success: false, message: "This account is deactivated" });
    const link = await issueSetPasswordLink(user._id);
    let emailed = false;
    if (emailConfigured() && user.email) {
      await sendEmail({ to: user.email, subject: "Set your CRM password", html: setPasswordTemplate({ ...user.toObject(), ...link }) })
        .then(() => (emailed = true))
        .catch((err) => console.error("Set-password email failed:", err.message));
    }
    res.json({ success: true, emailed, link: link.url, expiresAt: link.expiresAt, message: emailed ? `Link emailed to ${user.email}` : "Email isn't available - copy the link and send it to them" });
  } catch (err) {
    res.status(500).json({ success: false, message: "Could not create the link" });
  }
};
