#if WITH_DEV_AUTOMATION_TESTS

#include "MutableBuildLibrary.h"
#include "MutableGraphLibrary.h"
#include "Editor.h"
#include "Editor/TransBuffer.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialExpressionTextureSample.h"
#include "Misc/AutomationTest.h"
#include "Rendering/SkeletalMeshModel.h"
#include "ScopedTransaction.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FMutableLabReferenceUndo, "MutableLabTools.References.Undo",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FMutableLabReferenceUndo::RunTest(const FString&)
{
	// Use a private Undo queue so an unsuccessful replacement cannot undo
	// an unrelated edit in an interactive editor.
	auto* Buffer = NewObject<UTransBuffer>();
	Buffer->Initialize(1024 * 1024);
	TGuardValue<TObjectPtr<UTransactor>> RestoreTransactor(GEditor->Trans, Buffer);
	UPackage* Package = CreatePackage(*FString::Printf(TEXT("/Temp/MutableLabUndo_%s"), *FGuid::NewGuid().ToString()));
	auto* Sample = NewObject<UMaterialExpressionTextureSample>(Package, NAME_None, RF_Transactional);
	auto* Before = NewObject<UTexture2D>(Package);
	auto* After = NewObject<UTexture2D>(Package);
	Sample->Texture = Before;
	{
		FScopedTransaction Transaction(NSLOCTEXT("MutableLabTools", "UndoTest", "Replace sample texture"));
		if (!TestTrue(TEXT("Editor transaction active"), Transaction.IsOutstanding())) return false;
		TestEqual(TEXT("One replaced texture"), UMutableBuildLibrary::ReplaceObjectReferences(
			{Sample}, {Before}, {After}, false), 1);
	}
	TestTrue(TEXT("Texture replaced"), Sample->Texture == After);
	TestTrue(TEXT("Undo succeeded"), GEditor->UndoTransaction());
	TestTrue(TEXT("Undo restored original texture"), Sample->Texture == Before);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FMutableLabFlatFraction, "MutableLabTools.Mesh.FlatFraction",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FMutableLabFlatFraction::RunTest(const FString&)
{
	auto* Mesh = NewObject<USkeletalMesh>();
	Mesh->AddSourceModel();
	FSkeletalMeshLODModel& Lod = *new FSkeletalMeshLODModel();
	Mesh->GetImportedModel()->LODModels.Add(&Lod);
	FSkelMeshSection& Section = Lod.Sections.AddDefaulted_GetRef();
	Section.NumVertices = Lod.NumVertices = 3;
	Section.SoftVertices.AddZeroed(3);
	for (FSoftSkinVertex& V : Section.SoftVertices) V.TangentZ = FVector4f(0, 0, 1, 1);
	Section.SoftVertices[1].Position.X = 1;
	Section.SoftVertices[2].Position.Y = 1;
	Lod.IndexBuffer = {0, 0, 0, 0, 1, 2};
	for (int32 Triangles = 1; Triangles <= 2; ++Triangles)
	{
		Section.NumTriangles = Triangles;
		const FString Description = UMutableGraphLibrary::DescribeSkeletalMesh(Mesh);
		TSharedPtr<FJsonObject> Json;
		if (!TestTrue(TEXT("Valid JSON"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Description), Json))) return false;
		const auto Row = Json->GetArrayField(TEXT("imported_lods"))[0]->AsObject();
		TestEqual(TEXT("One degenerate triangle"), Row->GetIntegerField(TEXT("tris_degenerate")), 1);
		if (Triangles == 1)
			TestTrue(TEXT("Fraction unavailable for all-degenerate LOD"), Row->HasTypedField<EJson::Null>(TEXT("flat_fraction")));
		else
			TestEqual(TEXT("Fraction excludes degenerate triangles"), Row->GetNumberField(TEXT("flat_fraction")), 1.0);
	}
	return true;
}

#endif
