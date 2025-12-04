// src/controllers/complaintController.js
import pool from "../config/db.js";
import { sendMail } from "../utils/mailer.js";
import { Parser } from "json2csv";

/* =====================================================
   CREATE COMPLAINT
===================================================== */
// controllers/complaintController.js

export const createComplaint = async (req, res) => {
  try {
    const user_id = req.user.id; // student id
    const { category, description } = req.body;

    // Get student block & room (hostel removed)
    const [[userRow]] = await pool.query(
      "SELECT block, room FROM users WHERE id = ?",
      [user_id]
    );

    if (!userRow) {
      return res.status(404).json({ message: "User not found" });
    }

    const userBlock = userRow.block || null;
    const userRoom = userRow.room || null;

    // Image handling
    const image_url = req.file ? req.file.filename : null;


    // Insert complaint (REMOVED hostel field)
    const [result] = await pool.query(
      `INSERT INTO complaints 
      (user_id, category, description, block, room, image_url, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', NOW())`,
      [user_id, category, description, userBlock, userRoom, image_url]
    );

    return res.status(200).json({
      message: "Complaint submitted successfully",
      complaintId: result.insertId,
    });

  } catch (error) {
    console.error("❌ Error creating complaint:", error);
    res.status(500).json({ message: "Server error creating complaint" });
  }
};



/* =====================================================
   GET MY COMPLAINTS (Student)
===================================================== */
export const getMyComplaints = async (req, res) => {
  try {
    const user_id = req.user?.id;
    if (!user_id) return res.status(401).json({ message: "Unauthorized" });

    const [rows] = await pool.query(
      `SELECT 
         id, block, room, category, description, status, remark,
         CONCAT('http://localhost:5000/uploads/', COALESCE(c.image_url, '')) AS image_url,
         created_at, updated_at
       FROM complaints
       WHERE user_id = ?
       ORDER BY created_at DESC`,
      [user_id]
    );

    return res.json(rows);
  } catch (err) {
    console.error("❌ Error fetching user complaints:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* =====================================================
   GET ALL COMPLAINTS
===================================================== */
export const getAllComplaints = async (req, res) => {
  try {
    const role = req.user?.role;
    const userId = req.user?.id;
    if (!role) return res.status(401).json({ message: "Unauthorized" });
    await pool.query(`
      UPDATE complaints
      SET status = 'Escalated'
      WHERE status = 'pending' AND created_at < NOW() - INTERVAL 3 DAY
    `);
    let query = "";
    let values = [];

    if (role === "student") {
      query = `
        SELECT 
          c.id, c.block, c.room,c.category, c.description,
          c.status, c.remark, c.resolved_date,
          CONCAT('http://localhost:5000/uploads/', COALESCE(c.image_url, '')) AS image_url,
          c.created_at,
          u.name AS student_name, u.email AS student_email,
          u.block AS student_block, u.room AS student_room
        FROM complaints c
        JOIN users u ON c.user_id = u.id
        WHERE c.user_id = ?
        ORDER BY c.created_at DESC
      `;
      values = [userId];
    }

    else if (["warden", "chief_warden", "admin"].includes(role)) {
      query = `
        SELECT
          c.id, c.block, c.room,c.category, c.description,
          c.status, c.remark, c.resolved_date, c.created_at,
          CONCAT('http://localhost:5000/uploads/', COALESCE(c.image_url, '')) AS image_url,
          u.name AS student_name, u.email AS student_email,
          u.block AS student_block, u.room AS student_room
        FROM complaints c
        JOIN users u ON c.user_id = u.id
        ORDER BY c.created_at DESC
      `;
    }

    else {
      return res.status(403).json({ message: "Unauthorized role" });
    }

    const [rows] = await pool.query(query, values);
    return res.json(rows);
  } catch (err) {
    console.error("❌ Error fetching complaints:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* =====================================================
   GET SINGLE COMPLAINT BY ID
===================================================== */
export const getComplaintById = async (req, res) => {
  try {
    const id = req.params.id;
    const [[row]] = await pool.query(
      `SELECT 
         c.id, c.block, c.room,
         c.category, c.description, c.status, c.remark, c.resolved_date,
         CONCAT('http://localhost:5000/uploads/', COALESCE(c.image_url, '')) AS image_url,
         c.created_at,
         u.name AS student_name, u.email AS student_email,
         u.room AS student_room, u.block AS student_block
       FROM complaints c
       JOIN users u ON c.user_id = u.id
       WHERE c.id = ?`,
      [id]
    );

    if (!row) return res.status(404).json({ message: "Complaint not found" });
    return res.json(row);
  } catch (err) {
    console.error("❌ Error fetching complaint by ID:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* =====================================================
   GET RESOLVED COMPLAINTS
===================================================== */
export const getResolvedComplaints = async (req, res) => {
  try {
    const role = req.user?.role;
    if (!role) return res.status(401).json({ message: "Unauthorized" });

    const query = `
      SELECT
        c.id,
        c.block,
        c.room,
        c.category,
        c.description,
        c.status,
        c.remark,
        c.resolved_date,
        c.created_at,
        CONCAT('http://localhost:5000/uploads/', COALESCE(c.image_url, '')) AS image_url,
        u.email AS student_email,
        u.block AS student_block,
        u.room AS student_room
      FROM complaints c
      JOIN users u ON c.user_id = u.id
      WHERE c.status = 'resolved'
      ORDER BY c.updated_at DESC
    `;

    const [rows] = await pool.query(query);
    return res.json(rows);
  } catch (err) {
    console.error("❌ Error fetching resolved complaints:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


/* =====================================================
   NOTIFY WARDEN
===================================================== */
export const notifyWarden = async (req, res) => {
  try {
    const { complaintId } = req.body;
    if (!complaintId)
      return res.status(400).json({ message: "Complaint ID required" });

    // Fetch complaint with all important fields
    const [[complaint]] = await pool.query(
      "SELECT category, description, block, room, created_at FROM complaints WHERE id = ?",
      [complaintId]
    );

    if (!complaint)
      return res.status(404).json({ message: "Complaint not found" });

    // Fetch all warden emails
    const [wardens] = await pool.query(
      "SELECT email FROM users WHERE role='warden'"
    );

    // Email content for warden
    const emailHTML = `
      <h3>Complaint #${complaintId} Needs Immediate Attention</h3>
      <p><strong>Category:</strong> ${complaint.category}</p>
      <p><strong>Description:</strong> ${complaint.description}</p>
      <p><strong>Block:</strong> ${complaint.block}</p>
      <p><strong>Room:</strong> ${complaint.room}</p>
      <p><strong>Reported At:</strong> ${new Date(
      complaint.created_at
    ).toLocaleString()}</p>
      <hr>
      <p style="color:red;"><strong>This complaint requires action.</strong></p>
    `;

    // Send to each warden
    for (const w of wardens) {
      await sendMail({
        to: w.email,
        subject: `🚨 Complaint #${complaintId} Requires Attention`,
        html: emailHTML,
      });
    }

    return res.json({ message: "Warden(s) notified successfully" });
  } catch (err) {
    console.error("❌ Error notifying warden:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


export const updateComplaintStatus = async (req, res) => {
  try {
    const { role } = req.user;
    if (!["warden", "chief_warden", "admin"].includes(role))
      return res.status(403).json({ message: "Unauthorized role" });

    const complaintId = req.params.id;
    const { status, remark } = req.body;
    const resolvedDate = status === "resolved" ? new Date() : null;

    // Update complaint status in DB
    await pool.query(
      `UPDATE complaints SET status = ?, remark = ?, resolved_date = ? WHERE id = ?`,
      [status || "pending", remark || null, resolvedDate, complaintId]
    );

    // Fetch updated complaint along with student info
    const [[updated]] = await pool.query(
      `SELECT c.id, c.category, c.description,
          c.status, c.remark, c.resolved_date, c.created_at,
          u.email AS student_email,
          u.name AS student_name,
          u.block AS student_block,
          u.room AS student_room
   FROM complaints c
   JOIN users u ON c.user_id = u.id
   WHERE c.id = ?`,
      [complaintId]
    );


    // ✅ Send email to student if complaint resolved
    if (status === "resolved") {
      await sendMail({
        to: updated.student_email,
        subject: "Your Complaint Has Been Resolved",
        html: `
  <p>Hello ${updated.student_name},</p>
  <p>Your complaint has been resolved with the following details:</p>
  <ul>
    <li><strong>Category:</strong> ${updated.category}</li>
    <li><strong>Description:</strong> ${updated.description}</li>
    <li><strong>Block:</strong> ${updated.student_block}</li>
    <li><strong>Room:</strong> ${updated.student_room}</li>
    <li><strong>Resolved on:</strong> ${new Date(updated.resolved_date).toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
        })}</li>
  </ul>
  <p>Thanks,<br/>Hostel Administration</p>
`,
      });
    }

    return res.json(updated);
  } catch (err) {
    console.error("❌ Error updating complaint:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


export const deleteComplaintsByMonth = async (req, res) => {
  try {
    let { month, year } = req.body;

    if (!month || !year) {
      return res.status(400).json({ message: "Month and Year required" });
    }

    // Ensure numeric (MySQL compares numbers, not strings)
    month = Number(month);
    year = Number(year);

    if (isNaN(month) || isNaN(year)) {
      return res.status(400).json({ message: "Invalid month or year" });
    }

    const sql = `
      DELETE FROM complaints
      WHERE MONTH(created_at) = ?
        AND YEAR(created_at) = ?
    `;

    const [result] = await pool.query(sql, [month, year]);

    return res.status(200).json({
      message: "Complaints deleted for selected month",
      deleted: result.affectedRows,
    });

  } catch (error) {
    console.error("❌ Error deleting complaints by month:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

export const exportResolvedComplaintsCSV = async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT 
        c.id,
        c.category,
        c.description,
        c.status,
        c.remark,
        DATE_FORMAT(c.created_at, '%d-%m-%Y %H:%i:%s') AS created_at,
        DATE_FORMAT(c.resolved_date, '%d-%m-%Y %H:%i:%s') AS resolved_date,
        u.email AS student_email,
        u.block AS student_block,
        u.room AS student_room
      FROM complaints c
      JOIN users u ON c.user_id = u.id
      WHERE c.status = 'resolved'
      ORDER BY c.resolved_date DESC
    `);

    const fields = [
      "id",
      "category",
      "description",
      "status",
      "remark",
      "created_at",
      "resolved_date",
      "student_email",
      "student_block",
      "student_room",
    ];

    const parser = new Parser({ fields });
    const csv = parser.parse(rows);

    res.header("Content-Type", "text/csv");
    res.attachment("resolved_complaints.csv");
    return res.send(csv);

  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Server error generating CSV" });
  }
};
