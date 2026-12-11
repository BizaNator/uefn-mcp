// Editor-only graph, build and bake helpers. Bake uses version-sensitive internal Mutable headers.
using System.IO;
using UnrealBuildTool;
public class MutableLabTools : ModuleRules
{
	public MutableLabTools(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });
		PrivateDependencyModuleNames.AddRange(new string[] { "UnrealEd", "CustomizableObject", "CustomizableObjectEditor", "Json", "JsonUtilities", "AssetRegistry" });
		// mutable_build (MutableBuildLibrary): Blueprint graph repair, thumbnails, Slate screenshots.
		PrivateDependencyModuleNames.AddRange(new string[] { "Slate", "SlateCore", "BlueprintGraph", "GraphEditor", "ImageCore", "AssetTools" });
		// Mutable "Internal" headers are NOT on a project module's include path in an installed engine; the two symbols we
		// use from them (UCustomizableObjectSystemPrivate::MainTick, BakeCustomizableObjectInstance) ARE exported.
		string MutableSrc = Path.Combine(EngineDirectory, "Plugins", "Mutable", "Source");
		PrivateIncludePaths.Add(Path.Combine(MutableSrc, "CustomizableObject", "Internal"));
		PrivateIncludePaths.Add(Path.Combine(MutableSrc, "CustomizableObjectEditor", "Internal"));
		PrivateIncludePaths.Add(Path.Combine(MutableSrc, "MutableRuntime", "Internal"));
		PrivateDependencyModuleNames.Add("MutableRuntime");
	}
}
