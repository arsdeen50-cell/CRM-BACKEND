import express from "express";
import isAuthenticated from "../middlewares/isAuthentications.js";
import { loadCurrentUser } from "../utils/access.js";
import * as c from "../controllers/salon.controller.js";
import * as sec from "../controllers/salonSecurity.controller.js";

/* Salon module, mounted only when SALON_MODE=true. See controllers/salon.controller.js for who can do what. */
const router = express.Router();
router.use(isAuthenticated, loadCurrentUser);
const { superOnly, managers, superOr } = c;

router.get("/me", c.me);
router.get("/today", c.today);
router.put("/settings", superOr("settings"), c.updateSettings);

router.get("/services", c.listServices);
router.post("/services", superOnly, c.saveService);
router.put("/services/:id", superOnly, c.saveService);
router.delete("/services/:id", superOnly, c.deleteService);

router.get("/staff", c.listStaff);
router.post("/staff", managers, c.saveStaff);
router.put("/staff/:id", managers, c.saveStaff);
router.delete("/staff/:id", superOnly, c.deleteStaff);
router.post("/staff/:id/login", managers, c.createStaffLogin);
router.post("/staff/:id/login/:action", managers, c.staffLoginAction);

router.get("/admins", superOnly, c.listAdmins);
router.post("/admins", superOnly, c.createAdmin);
router.post("/admins/:userId/:action", superOnly, c.adminAction);

router.get("/customers", managers, c.listCustomers);
router.get("/customers/:id", managers, c.getCustomer);
router.post("/customers", managers, c.saveCustomer);
router.put("/customers/:id", managers, c.saveCustomer);
router.delete("/customers/:id", superOnly, c.deleteCustomer);

router.get("/appointments", c.listAppointments);
router.post("/appointments", managers, c.saveAppointment);
router.put("/appointments/:id", managers, c.saveAppointment);
router.post("/appointments/:id/status", c.setAppointmentStatus);
router.delete("/appointments/:id", superOnly, c.deleteAppointment);

router.get("/bills", managers, c.listBills);
router.get("/bills/:id", managers, c.getBill);
router.post("/bills", managers, c.createBill);
router.post("/bills/:id/payment", managers, c.addPayment);
router.post("/bills/:id/void", superOnly, c.voidBill);

router.get("/reports", superOnly, c.reports);

// Selfie attendance: everyone punches; salon admins see the day; owners get flagged punches
router.get("/attendance/me", sec.myAttendance);
router.post("/attendance/punch", sec.selfieUpload, sec.punch);
router.get("/attendance", managers, sec.dayAttendance);
router.get("/attendance/:id/photo/:which", sec.attendancePhoto);

// Owner's Security page: device approvals and login history
router.get("/security", superOnly, sec.securityOverview);
router.post("/security/devices/:id/:action", superOnly, sec.deviceAction);

export default router;
