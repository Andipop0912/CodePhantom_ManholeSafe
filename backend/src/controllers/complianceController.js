const prisma = require('../config/db');
const complianceScoreService = require('../services/complianceScoreService');
const complianceCertificateService = require('../services/complianceCertificateService');

const getComplianceScore = async (req, res, next) => {
  try {
    const contractorId = parseInt(req.params.id, 10);
    const contractor = await prisma.contractor.findUnique({ where: { id: contractorId } });
    if (!contractor) {
      return res.status(404).json({ message: 'Contractor not found.' });
    }

    const result = await complianceScoreService.getContractorComplianceScore(contractorId);
    res.json({ contractor_id: contractorId, contractor_name: contractor.name, ...result });
  } catch (error) {
    next(error);
  }
};

const exportComplianceCertificate = async (req, res, next) => {
  try {
    const contractorId = parseInt(req.params.id, 10);
    await complianceCertificateService.streamComplianceCertificate(contractorId, res);
  } catch (error) {
    if (error.message === 'Contractor not found.') {
      return res.status(404).json({ message: error.message });
    }
    next(error);
  }
};

module.exports = { getComplianceScore, exportComplianceCertificate };
