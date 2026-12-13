const mongoose = require('mongoose');

const gigSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  title: {
    type: String,
    required: true,
    trim: true
  },
  recruiter: {
    type: String,
    default: 'Verified Recruiter'
  },
  avatar: {
    type: String,
    default: ''
  },
  city: {
    type: String,
    default: 'Remote'
  },
  budget: {
    type: String,
    required: true
  },
  category: {
    type: String,
    default: 'Reel Editing'
  },
  deadline: {
    type: String,
    default: 'Within 24 Hours'
  },
  hoursLeft: {
    type: Number,
    default: 24
  },
  brief: {
    type: String,
    default: ''
  },
  referenceLink: {
    type: String,
    default: ''
  },
  applicantsCount: {
    type: Number,
    default: 1
  },
  appliedBy: {
    type: [String],
    default: []
  },
  status: {
    type: String,
    enum: ['urgent', 'active', 'filled'],
    default: 'urgent'
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Gig', gigSchema);
