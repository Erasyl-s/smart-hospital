// Отделения: палаты и койки вместе с пациентами, которые на них лежат.
const Department = require('./model');
const Patient = require('../patients/model');

// Два запроса и сборка в памяти: отделений и коек немного (десятки),
// поэтому так проще и понятнее, чем $lookup с вложенными массивами
async function listWithBeds() {
  const [departments, patients] = await Promise.all([
    Department.find().sort({ name: 1 }).populate('headDoctorId', 'fullName').lean(),
    Patient.find({ bed: { $ne: null } }).select('fullName bed').lean(),
  ]);

  // Ключ «отделение/палата/койка» → пациент
  const key = (depId, ward, bedNo) => `${depId}/${ward}/${bedNo}`;
  const occupants = new Map(patients.map((p) => [key(p.bed.departmentId, p.bed.ward, p.bed.bedNo), p]));

  return departments.map((dep) => ({
    ...dep,
    wards: dep.wards.map((ward) => ({
      ...ward,
      beds: ward.beds.map((bed) => {
        const patient = occupants.get(key(dep._id, ward.number, bed.no));
        return { ...bed, patient: patient ? { _id: patient._id, fullName: patient.fullName } : null };
      }),
    })),
  }));
}

module.exports = { listWithBeds };
